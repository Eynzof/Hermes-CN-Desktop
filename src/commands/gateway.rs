use serde::Serialize;
use tauri::State;

use crate::error::AppError;
use crate::process::dashboard::{build_gateway_url, fetch_session_token};
use crate::state::{AppState, AppStateInner};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeConfig {
    pub(crate) startup: crate::bootstrap::progress::StartupStatus,
    pub startup_sample_claimed: bool,
    pub api_base_url: String,
    pub gateway_url: String,
    pub session_token: Option<String>,
    /// Installed managed-runtime kernel version used by the initial renderer
    /// compatibility gate. External connections have no local kernel contract.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kernel_version: Option<String>,
    pub current_profile: String,
    /// Monotonic profile epoch in `AppState` for rejecting stale renderer results (R5 P0).
    pub profile_generation: u64,
    /// "managed", "local" or "remote".
    pub connection_mode: String,
    /// Whether REST/Gateway requests can currently reach a configured backend.
    pub backend_ready: bool,
    /// Whether the desktop is intentionally stopping and respawning the managed
    /// gateway (backup/migration, runtime update,
    /// or supervisor auto-restart) while desired state remains running.
    pub backend_restarting: bool,
    pub guide_state: String,
    pub managed_runtime_desired_state: String,
    pub managed_runtime_lifecycle_state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub managed_runtime_error: Option<String>,
    /// Running as the portable (unzip-and-run) distribution — the desktop
    /// update dialog switches to "download the zip and re-extract" guidance.
    pub portable: bool,
    /// True when attached to a canonical `hermes-gateway-v1` local Gateway via native tickets.
    pub native_gateway: bool,
    /// Host OS target normalized for remote config targeting (`darwin`, `win32`, `linux`).
    pub host_platform: String,
    /// Host CPU architecture normalized for remote config targeting (`arm64`, `x64`, etc.).
    pub host_arch: String,
    /// Combined platform+arch identifier (`darwin-arm64`, `darwin-x64`, `win32-x64`, `linux-x64`).
    pub platform_arch: String,
    /// Process-level opt-out, including native QA runs of release binaries.
    pub telemetry_disabled: bool,
}

pub(super) fn telemetry_disabled_from_env() -> bool {
    ["HERMES_DISABLE_TELEMETRY", "HERMES_NO_ANALYTICS"]
        .iter()
        .any(|key| {
            std::env::var(key).is_ok_and(|value| {
                matches!(
                    value.trim().to_ascii_lowercase().as_str(),
                    "1" | "true" | "yes" | "on"
                )
            })
        })
}

fn current_host_platform_arch() -> (String, String, String) {
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        other => other,
    };
    let arch = match std::env::consts::ARCH {
        "aarch64" => "arm64",
        "x86_64" => "x64",
        other => other,
    };
    (os.to_string(), arch.to_string(), format!("{os}-{arch}"))
}

/// What the managed Gateway is doing, for the group list's "群聊服务启动中".
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagedGatewayStatus {
    pub phase: crate::gateway_telemetry::Phase,
}

#[tauri::command]
pub fn managed_gateway_status(
    state: State<'_, AppState>,
) -> Result<ManagedGatewayStatus, AppError> {
    let managed = state.inner.lock()?.connection_mode == crate::connection::ConnectionMode::Managed;
    Ok(ManagedGatewayStatus {
        phase: if managed {
            crate::gateway_telemetry::phase()
        } else {
            crate::gateway_telemetry::Phase::Off
        },
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartManagedGatewayResult {
    /// External connections retain their own start action.
    pub handled: bool,
}

#[tauri::command]
pub async fn start_managed_gateway(
    state: State<'_, AppState>,
) -> Result<StartManagedGatewayResult, AppError> {
    start_group_gateway(&state).await
}

pub(crate) async fn start_group_gateway(
    state: &AppState,
) -> Result<StartManagedGatewayResult, AppError> {
    let recover = {
        let inner = state.inner.lock()?;
        if inner.connection_mode != crate::connection::ConnectionMode::Managed {
            return Ok(StartManagedGatewayResult { handled: false });
        }
        if inner.dashboard_restart_in_flight || inner.app_update_in_flight {
            return Err(AppError::ProfileSwitchInFlight);
        }
        inner.dashboard_handle.is_none() || crate::supervisor::is_paused()
    };
    if recover {
        // A paused supervisor ignores wake events. The guarded restart
        // resumes supervision only after the new owner has been admitted.
        crate::commands::runtime_manager::restart_dashboard(state).await?;
    }
    // Recovery may have published a different default profile root.
    let (home, base) = {
        let inner = state.inner.lock()?;
        if inner.connection_mode != crate::connection::ConnectionMode::Managed
            || inner.dashboard_restart_in_flight
            || inner.app_update_in_flight
        {
            return Err(AppError::ProfileSwitchInFlight);
        }
        (inner.hermes_home.clone(), inner.hermes_home_base.clone())
    };
    if recover {
        if let Some(app) = state.desktop.get() {
            use tauri::Emitter;
            crate::supervisor::ensure_managed_background_tasks_started(app);
            crate::app::seed_managed_homes(app, base.into());
            let _ = app.emit("managed-runtime-changed", ());
            crate::tray::sync_menu_from_runtime(app);
        }
    } else {
        crate::supervisor::trigger_wake();
    }
    crate::gateway_telemetry::reconcile_profile(state, &home)
        .await
        .map_err(|err| match err {
            AppError::RuntimeUnavailable(detail) => {
                AppError::RuntimeUnavailable(format!("无法启动群聊服务：{detail}"))
            }
            other => other,
        })?;
    Ok(StartManagedGatewayResult { handled: true })
}

fn is_backend_restarting(
    connection_mode: crate::connection::ConnectionMode,
    dashboard_restart_in_flight: bool,
    desired_state: crate::desktop_control::ManagedRuntimeDesiredState,
) -> bool {
    connection_mode == crate::connection::ConnectionMode::Managed
        && dashboard_restart_in_flight
        && desired_state == crate::desktop_control::ManagedRuntimeDesiredState::Running
}

#[tauri::command]
pub fn get_runtime_config(
    state: State<'_, AppState>,
    claim_startup: Option<bool>,
) -> Result<RuntimeConfig, AppError> {
    let inner = state.inner.lock()?;
    let current_runtime = crate::process::runtime::read_current_record();
    let installed = current_runtime.is_some();
    let kernel_version = if inner.connection_mode == crate::connection::ConnectionMode::Managed {
        current_runtime
            .as_ref()
            .map(|record| record.kernel_version.clone())
    } else {
        None
    };
    let managed_running = inner.connection_mode == crate::connection::ConnectionMode::Managed
        && inner
            .dashboard_handle
            .as_ref()
            .is_some_and(|handle| handle.is_managed());
    let view = crate::desktop_control::observe_runtime(installed, managed_running);
    let control = view.control;
    let backend_restarting = is_backend_restarting(
        inner.connection_mode,
        inner.dashboard_restart_in_flight,
        control.managed_runtime_desired_state,
    );
    let credentials = fixed_gateway_url(&inner).unwrap_or_else(|| RefreshGatewayResult {
        gateway_url: inner.gateway_url.clone(),
        session_token: inner.session_token.clone(),
    });
    let (host_platform, host_arch, platform_arch) = current_host_platform_arch();
    // Only the first renderer requests this. Polls, profile refreshes and
    // recovering WebViews still get a fresh clock without a second sample.
    let (startup, startup_sample_claimed) = {
        let mut boot = state.startup.lock()?;
        (
            boot.snapshot(),
            claim_startup == Some(true) && boot.claim_sample(),
        )
    };
    Ok(RuntimeConfig {
        startup,
        startup_sample_claimed,
        api_base_url: inner.api_base_url.clone(),
        gateway_url: credentials.gateway_url,
        session_token: credentials.session_token,
        kernel_version,
        current_profile: inner.current_profile.clone(),
        profile_generation: inner.profile_generation,
        connection_mode: inner.connection_mode.as_str().to_string(),
        backend_ready: inner.dashboard_handle.is_some() && !inner.api_base_url.trim().is_empty(),
        backend_restarting,
        guide_state: control.guide_state.as_str().to_string(),
        managed_runtime_desired_state: control.managed_runtime_desired_state.as_str().to_string(),
        managed_runtime_lifecycle_state: view.lifecycle.into(),
        managed_runtime_error: view.error,
        portable: crate::process::runtime::portable_mode_active(),
        native_gateway: inner.native_gateway.is_some(),
        host_platform,
        host_arch,
        platform_arch,
        telemetry_disabled: telemetry_disabled_from_env(),
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshGatewayResult {
    pub gateway_url: String,
    pub session_token: Option<String>,
}

#[tauri::command]
pub async fn refresh_gateway_url(
    state: State<'_, AppState>,
) -> Result<RefreshGatewayResult, AppError> {
    refresh_gateway_url_for_state(&state).await
}

async fn refresh_gateway_url_for_state(state: &AppState) -> Result<RefreshGatewayResult, AppError> {
    let (api_base_url, current_token, owner) = {
        let inner = state.inner.lock()?;
        if let Some(current) = fixed_gateway_url(&inner) {
            return Ok(current);
        }
        (
            inner.api_base_url.clone(),
            inner.session_token.clone(),
            crate::process::ws_dialer::BackendSnapshot::capture(&inner),
        )
    };

    let env_token = std::env::var("HERMES_DESKTOP_SESSION_TOKEN")
        .ok()
        .or_else(|| std::env::var("HERMES_DASHBOARD_SESSION_TOKEN").ok());
    // Dashboard session tokens are process-local and rotate on every restart.
    // A refresh that races the dashboard coming back up (e.g. right after a
    // runtime update) sees `fetch_session_token` fail and return None. Treat
    // that as "token unchanged" and keep the token we already have rather than
    // clobbering a valid token with None — otherwise every subsequent proxied
    // request drops its Authorization header and 401s until the next restart.
    let fresh_token = match env_token {
        Some(t) => Some(t),
        None => fetch_session_token(&api_base_url).await.or(current_token),
    };

    let mut inner = state.inner.lock()?;
    if !owner.matches(&inner) {
        return Ok(
            fixed_gateway_url(&inner).unwrap_or_else(|| RefreshGatewayResult {
                gateway_url: inner.gateway_url.clone(),
                session_token: inner.session_token.clone(),
            }),
        );
    }
    Ok(finish_gateway_refresh(
        &mut inner,
        &api_base_url,
        fresh_token,
    ))
}

// Native connections use one-shot tickets. Remote tokens are static. Check
// again after fetching because a switch can happen even at the same origin.
fn fixed_gateway_url(inner: &AppStateInner) -> Option<RefreshGatewayResult> {
    if let Some(native) = &inner.native_gateway {
        return Some(RefreshGatewayResult {
            gateway_url: build_gateway_url(&native.endpoint().api_origin, None),
            session_token: None,
        });
    }
    if inner.connection_mode == crate::connection::ConnectionMode::Managed {
        return Some(RefreshGatewayResult {
            gateway_url: String::new(),
            session_token: None,
        });
    }
    (inner.connection_mode == crate::connection::ConnectionMode::Remote).then(|| {
        RefreshGatewayResult {
            gateway_url: inner.gateway_url.clone(),
            session_token: inner.session_token.clone(),
        }
    })
}

fn finish_gateway_refresh(
    inner: &mut AppStateInner,
    requested_url: &str,
    token: Option<String>,
) -> RefreshGatewayResult {
    if let Some(current) = fixed_gateway_url(inner) {
        return current;
    }
    if inner.api_base_url == requested_url {
        inner.gateway_url = build_gateway_url(requested_url, token.as_deref());
        inner.session_token = token;
    }
    RefreshGatewayResult {
        gateway_url: inner.gateway_url.clone(),
        session_token: inner.session_token.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::is_backend_restarting;
    use crate::connection::ConnectionMode;
    use crate::desktop_control::ManagedRuntimeDesiredState;
    use pretty_assertions::assert_eq;

    use crate::state::test_native_client as native_client;

    #[test]
    #[serial_test::serial]
    fn either_process_opt_out_disables_telemetry() {
        use std::env;

        struct RestoreEnv(&'static str, Option<std::ffi::OsString>);
        impl Drop for RestoreEnv {
            fn drop(&mut self) {
                match &self.1 {
                    Some(value) => env::set_var(self.0, value),
                    None => env::remove_var(self.0),
                }
            }
        }

        let keys = ["HERMES_DISABLE_TELEMETRY", "HERMES_NO_ANALYTICS"];
        let _restore = keys.map(|key| RestoreEnv(key, env::var_os(key)));
        for key in keys {
            env::remove_var(key);
        }
        assert!(!super::telemetry_disabled_from_env());

        for key in keys {
            for value in ["1", "true", "YES", "on", "  TrUe  "] {
                env::set_var(key, value);
                assert!(super::telemetry_disabled_from_env(), "{key}={value:?}");
            }
            for value in ["0", "false", "", "   "] {
                env::set_var(key, value);
                assert!(!super::telemetry_disabled_from_env(), "{key}={value:?}");
            }
            env::remove_var(key);
        }
        for (left, right) in [("0", "1"), ("yes", "false")] {
            env::set_var(keys[0], left);
            env::set_var(keys[1], right);
            assert!(super::telemetry_disabled_from_env());
        }
    }

    #[test]
    fn late_dashboard_refresh_cannot_return_tokens_after_a_native_switch() {
        let state = crate::state::AppState::default();
        let mut inner = state.inner.lock().unwrap();
        let origin = "http://127.0.0.1:9120";
        inner.api_base_url = origin.into();
        inner.gateway_url = super::build_gateway_url(origin, Some("legacy"));
        inner.session_token = Some("legacy".into());
        inner.native_gateway = Some(native_client(origin));
        let result = super::finish_gateway_refresh(&mut inner, origin, Some("late".into()));
        assert_eq!(result.gateway_url, "ws://127.0.0.1:9120/api/ws");
        assert_eq!(result.session_token, None);
        assert_eq!(inner.session_token.as_deref(), Some("legacy"));
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn detached_managed_refresh_never_scrapes_or_reuses_external_credentials() {
        let server = wiremock::MockServer::start().await;
        let state = crate::state::AppState::default();
        {
            let mut inner = state.inner.lock().unwrap();
            inner.api_base_url = server.uri();
            inner.gateway_url = super::build_gateway_url(&server.uri(), Some("stale"));
            inner.session_token = Some("stale".into());
            assert!(matches!(
                inner.dashboard_auth(),
                crate::state::DashboardAuth::Unavailable
            ));
        }
        let result = super::refresh_gateway_url_for_state(&state).await.unwrap();
        assert!(result.gateway_url.is_empty());
        assert_eq!(result.session_token, None);
        assert!(server.received_requests().await.unwrap().is_empty());
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn native_gateway_refresh_skips_html_and_never_returns_a_legacy_token() {
        let server = wiremock::MockServer::start().await;
        let state = crate::state::AppState::default();
        {
            let mut inner = state.inner.lock().unwrap();
            inner.api_base_url = server.uri();
            inner.gateway_url = super::build_gateway_url(&server.uri(), None);
            inner.session_token = Some("legacy".into());
            inner.native_gateway = Some(native_client(&server.uri()));
        }
        let result = super::refresh_gateway_url_for_state(&state).await.unwrap();
        assert_eq!(
            result.gateway_url,
            format!("ws://{}/api/ws", server.address())
        );
        assert_eq!(result.session_token, None);
        assert!(server.received_requests().await.unwrap().is_empty());
    }

    #[test]
    fn backend_restarting_only_true_for_managed_running_in_flight_restart() {
        assert_eq!(
            is_backend_restarting(
                ConnectionMode::Managed,
                true,
                ManagedRuntimeDesiredState::Running,
            ),
            true
        );
        assert_eq!(
            is_backend_restarting(
                ConnectionMode::Managed,
                false,
                ManagedRuntimeDesiredState::Running,
            ),
            false
        );
        assert_eq!(
            is_backend_restarting(
                ConnectionMode::Managed,
                true,
                ManagedRuntimeDesiredState::Stopped,
            ),
            false
        );
        assert_eq!(
            is_backend_restarting(
                ConnectionMode::Managed,
                true,
                ManagedRuntimeDesiredState::Uninstalled,
            ),
            false
        );
        assert_eq!(
            is_backend_restarting(
                ConnectionMode::Local,
                true,
                ManagedRuntimeDesiredState::Running,
            ),
            false
        );
        assert_eq!(
            is_backend_restarting(
                ConnectionMode::Remote,
                true,
                ManagedRuntimeDesiredState::Running,
            ),
            false
        );
    }
}
