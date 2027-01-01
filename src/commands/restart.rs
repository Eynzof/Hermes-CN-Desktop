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

/// The preview sandbox follows the selected home. YOLO belongs to a session.
pub(crate) fn apply_profile_runtime_flags(
    inner: &mut crate::state::AppStateInner,
    sandbox_offline: bool,
) {
    // Soft profile switches and restores keep the multiplexed main link,
    // but a live call belongs exclusively to the previous profile.
    crate::commands::voice_live::shutdown();
    inner.yolo_mode = false;
    if let Some(ref sandbox) = inner.preview_sandbox {
        sandbox.set_pure_offline(sandbox_offline);
    }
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
    let env = crate::process::managed_env::LaunchEnv::acquire()?;
    if let Some(meta) = owner_for_drain(state, lock).await? {
        env.validate()?;
        if meta.gateway_home != env.policy.gateway_home() || meta.host_state_dir != lock.host {
            return Err(AppError::ProfileNotOwner);
        }
        let was_alive = !meta.peer.exited();
        lifecycle::drain(lock, &meta, state.desktop.get()).await?;
        return Ok(was_alive);
    }
    Ok(false)
}

/// A mode switch can leave our managed Core running behind a remote or
/// local UI. Only the launch record for this runtime root grants authority
/// to stop it. Keep the user's next-start preference intact.
pub(crate) async fn stop_for_full_quit(state: &AppState) -> Result<(), AppError> {
    let lock = LifecycleLock::acquire().await?;
    if !managed_gateway::recorded_owner_alive() {
        return Ok(());
    }
    let env = crate::process::managed_env::LaunchEnv::acquire()?;
    let cached = cached_gateway(state)?.filter(|meta| meta.recorded_owner(&lock));
    lifecycle::drain_for_quit(&lock, &env, cached).await
}

fn cached_gateway(
    state: &AppState,
) -> Result<Option<managed_gateway::ManagedGatewayMeta>, AppError> {
    let inner = state.inner.lock()?;
    Ok(inner
        .dashboard_handle
        .as_ref()
        .and_then(|h| h.managed_gateway.clone()))
}

pub(crate) async fn owner_for_drain(
    state: &AppState,
    lock: &LifecycleLock,
) -> Result<Option<managed_gateway::ManagedGatewayMeta>, AppError> {
    match cached_gateway(state)? {
        Some(meta) => Ok(Some(meta)),
        None => managed_gateway::discover_for_drain(lock).await,
    }
}

pub(crate) async fn stop_current_dashboard(
    state: &AppState,
    lock: &LifecycleLock,
) -> Result<(), AppError> {
    drain_detached(state, lock).await?;
    detach_dashboard(state)
}

/// Forget the UI attachment only. A mode switch must leave Core running.
pub(crate) fn detach_dashboard(state: &AppState) -> Result<(), AppError> {
    state.inner.lock()?.detach();
    crate::commands::kanban_events::shutdown();
    crate::commands::voice_live::shutdown();
    Ok(())
}

/// Release the dashboard-restart guard claimed by [`try_begin_restart`].
pub fn end_restart(state: &AppState) {
    let mut inner = state.inner.lock().unwrap_or_else(|e| e.into_inner());
    inner.dashboard_restart_in_flight = false;
}

/// What a respawn ended up doing.
pub enum RespawnOutcome {
    /// `target_home` is now running.
    Spawned,
    /// `target_home` failed to boot; `recovery_home` is running instead.
    Recovered { error: String },
    /// Both `target_home` and `recovery_home` failed — no managed gateway is running.
    Down {
        error: String,
        recovery_error: String,
    },
}

/// Connection details after recovery from an update, restore or crash.
pub struct RespawnResult {
    pub outcome: RespawnOutcome,
    pub api_base_url: Option<String>,
    pub gateway_url: Option<String>,
    pub session_token: Option<String>,
}

/// Used after a staged update/restore and for supervisor recovery. Never
/// drain a new owner which won a concurrent Core-initiated restart.
pub(crate) async fn resume_locked(
    state: &AppState,
    lock: &LifecycleLock,
    target_home: &str,
    recovery_home: &str,
) -> Result<RespawnResult, AppError> {
    tokio::time::sleep(Duration::from_millis(800)).await;

    // Restore the selected home or report recovery to the caller.
    let target_error = match spawn_and_adopt(state, lock, target_home).await {
        Ok((api_base_url, gateway_url)) => {
            return Ok(RespawnResult {
                outcome: RespawnOutcome::Spawned,
                api_base_url: Some(api_base_url),
                gateway_url: Some(gateway_url),
                session_token: None,
            });
        }
        Err(e @ (AppError::GatewayOwnerRefused(_) | AppError::RuntimeSmokeFailed(_))) => {
            return Err(e)
        }
        Err(e) => e.to_string(),
    };

    log::error!(
        "Managed gateway failed to start for {}: {}; attempting recovery onto {}",
        target_home,
        target_error,
        recovery_home
    );

    match spawn_and_adopt(state, lock, recovery_home).await {
        Ok((api_base_url, gateway_url)) => Ok(RespawnResult {
            outcome: RespawnOutcome::Recovered {
                error: target_error,
            },
            api_base_url: Some(api_base_url),
            gateway_url: Some(gateway_url),
            session_token: None,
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

/// Reattach to the managed Gateway and restore the selected profile.
pub(crate) async fn spawn_and_adopt(
    state: &AppState,
    lock: &LifecycleLock,
    hermes_home: &str,
) -> Result<(String, String), AppError> {
    crate::state::set_runtime_exit_code(None);
    let env = crate::process::managed_env::LaunchEnv::acquire()?;
    spawn_and_adopt_with(state, lock, hermes_home, &env).await
}

pub(crate) async fn spawn_and_adopt_with(
    state: &AppState,
    lock: &LifecycleLock,
    hermes_home: &str,
    env: &std::sync::Arc<crate::process::managed_env::LaunchEnv>,
) -> Result<(String, String), AppError> {
    crate::state::set_runtime_exit_code(None);
    let isolated = env.policy.isolated();
    let hermes_home = match isolated {
        Some(home) => home.resolved.to_str().ok_or(AppError::ProfileNotOwner)?,
        None => hermes_home,
    };
    let urls = managed_gateway::ensure_with(lock, env, |backend| {
        let sandbox_offline = crate::ui_store::artifact_sandbox_offline(hermes_home);
        let mut inner = state.inner.lock()?;
        env.validate()?;
        if isolated.is_some()
            && (inner.hermes_home_base != hermes_home || inner.current_profile != "default")
        {
            inner.profile_generation = inner
                .profile_generation
                .checked_add(1)
                .ok_or(AppError::NotReady)?;
            inner.hermes_home_base = hermes_home.to_owned();
            inner.current_profile = "default".into();
        }
        Ok(adopt_backend(
            &mut inner,
            backend,
            hermes_home,
            sandbox_offline,
        ))
    })
    .await?;
    crate::supervisor::resume_after_manual_restart();
    Ok(urls)
}

/// Publish the connection under the caller's lock so a host can commit a
/// new profile in the same critical section as the new backend generation.
pub(crate) fn adopt_backend(
    inner: &mut crate::state::AppStateInner,
    backend: managed_gateway::ManagedBackend,
    hermes_home: &str,
    sandbox_offline: bool,
) -> (String, String) {
    let handle = backend.handle;
    let gateway_url = dashboard::build_gateway_url(&handle.api_base_url, None);
    let api_base_url = handle.api_base_url.clone();
    inner.invalidate_backend();
    inner.api_base_url = handle.api_base_url.clone();
    inner.gateway_url = gateway_url.clone();
    inner.session_token = None;
    inner.oauth_session = None;
    inner.native_gateway = Some(backend.native_gateway);
    inner.hermes_home = hermes_home.to_string();
    apply_profile_runtime_flags(inner, sandbox_offline);
    inner.last_runtime_error = None;
    inner.dashboard_handle = Some(handle);
    (api_base_url, gateway_url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audit_edge_inner_poison() {
        let state = AppState::new();
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = RestartGuard::try_begin(&state).unwrap().unwrap();
            let _inner = state.inner.lock().unwrap();
            panic!("interrupt a guarded update");
        }));
        assert!(state.inner.is_poisoned());
        state.inner.clear_poison();
        assert!(RestartGuard::try_begin(&state).unwrap().is_some());
    }

    #[test]
    fn detaching_clears_old_credentials_and_invalidates_work() {
        let state = AppState::new();
        {
            let mut inner = state.inner.lock().unwrap();
            inner.api_base_url = "https://example.org".into();
            inner.connection_mode = crate::connection::ConnectionMode::Remote;
            inner.session_token = Some("remote".into());
        }
        detach_dashboard(&state).unwrap();
        let inner = state.inner.lock().unwrap();
        assert!(inner.session_token.is_none());
        assert!(inner.api_base_url.is_empty());
        assert_eq!(inner.backend_generation, 1);
    }
}
