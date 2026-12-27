use serde::Serialize;
use tauri::State;

use crate::error::AppError;
use crate::process::dashboard::{build_gateway_url, fetch_session_token};
use crate::state::AppState;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeConfig {
    pub api_base_url: String,
    pub gateway_url: String,
    pub session_token: Option<String>,
    /// Installed managed-runtime kernel version used by the initial renderer
    /// compatibility gate. External connections have no local kernel contract.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kernel_version: Option<String>,
    pub current_profile: String,
    /// "managed", "local" or "remote".
    pub connection_mode: String,
    /// Whether REST/Gateway requests can currently reach a configured backend.
    pub backend_ready: bool,
    /// Whether the desktop is intentionally stopping and respawning the managed
    /// dashboard (profile switch, YOLO toggle, backup/migration, runtime update,
    /// or supervisor auto-restart) while desired state remains running.
    pub backend_restarting: bool,
    pub guide_state: String,
    pub managed_runtime_desired_state: String,
    pub managed_runtime_lifecycle_state: String,
    /// Running as the portable (unzip-and-run) distribution — the desktop
    /// update dialog switches to "download the zip and re-extract" guidance.
    pub portable: bool,
    /// True when attached to a canonical `hermes-gateway-v1` local Gateway via native tickets.
    pub native_gateway: bool,
}

/// What the gateway watchdog is doing, for the group list's "群聊服务启动中".
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagedGatewayStatus {
    pub phase: crate::gateway_watchdog::Phase,
}

#[tauri::command]
pub fn managed_gateway_status(
    state: State<'_, AppState>,
) -> Result<ManagedGatewayStatus, AppError> {
    let managed = state.inner.lock()?.connection_mode == crate::connection::ConnectionMode::Managed;
    Ok(ManagedGatewayStatus {
        phase: if managed {
            reported_phase(crate::gateway_watchdog::phase(), || {
                !crate::gateway_watchdog::bot_profiles(&crate::process::runtime::hermes_home_dir())
                    .is_empty()
            })
        } else {
            crate::gateway_watchdog::Phase::Off
        },
    })
}

/// The watchdog decides only on its next poll (every 10 s, and at startup only once the
/// dashboard answers), so for a while after the app starts, or after a profile becomes a
/// bot, it still says `Off` though it is about to start the gateway. Group Chats made or
/// talked to in that window are hosted by the dashboard and handed to the gateway when it
/// comes up; a turn running across that handoff is lost and a topic started before it can
/// no longer be continued (kernel 1.0.3-cn.4). A bot profile means the gateway is wanted,
/// so report `Starting` until the watchdog catches up. Platforms-only installs still wait
/// for the watchdog: telling those needs the dashboard API.
fn reported_phase(
    published: crate::gateway_watchdog::Phase,
    has_bots: impl FnOnce() -> bool,
) -> crate::gateway_watchdog::Phase {
    use crate::gateway_watchdog::Phase;
    if published == Phase::Off && has_bots() {
        Phase::Starting
    } else {
        published
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartManagedGatewayResult {
    /// `false`: nothing done. The dashboard can start the gateway itself (the
    /// app runs on the default profile, or on a kernel it does not manage);
    /// use its restart action (`POST /api/gateway/restart`).
    pub handled: bool,
}

/// The group list's "启动群聊服务". On a named profile the dashboard's restart
/// action is refused (v1.0 kernels run the gateway from the root only), so
/// the app starts it the way the watchdog does, and unparks the profile if
/// `gateway stop` parked it. Errors are for the user.
#[tauri::command]
pub async fn start_managed_gateway(
    state: State<'_, AppState>,
) -> Result<StartManagedGatewayResult, AppError> {
    let (managed, hermes_home) = {
        let inner = state.inner.lock()?;
        (
            inner.connection_mode == crate::connection::ConnectionMode::Managed,
            inner.hermes_home.clone(),
        )
    };
    let root = crate::gateway_watchdog::gateway_home();
    if !managed || !crate::gateway_watchdog::is_named_profile_home(&hermes_home, &root) {
        return Ok(StartManagedGatewayResult { handled: false });
    }
    tauri::async_runtime::spawn_blocking(move || {
        crate::gateway_watchdog::start_for_named_profile(&hermes_home)
    })
    .await
    .map_err(|e| AppError::Internal(format!("没能启动群聊服务：{e}")))?
    .map_err(AppError::Internal)?;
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
pub fn get_runtime_config(state: State<'_, AppState>) -> Result<RuntimeConfig, AppError> {
    let inner = state.inner.lock()?;
    let control = crate::desktop_control::read();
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
            .is_some_and(|handle| handle.owns_process);
    let lifecycle =
        crate::desktop_control::managed_runtime_lifecycle_state(installed, managed_running);
    let backend_restarting = is_backend_restarting(
        inner.connection_mode,
        inner.dashboard_restart_in_flight,
        control.managed_runtime_desired_state,
    );
    Ok(RuntimeConfig {
        api_base_url: inner.api_base_url.clone(),
        gateway_url: inner.gateway_url.clone(),
        session_token: inner.session_token.clone(),
        kernel_version,
        current_profile: inner.current_profile.clone(),
        connection_mode: inner.connection_mode.as_str().to_string(),
        backend_ready: inner.dashboard_handle.is_some() && !inner.api_base_url.trim().is_empty(),
        backend_restarting,
        guide_state: control.guide_state.as_str().to_string(),
        managed_runtime_desired_state: control.managed_runtime_desired_state.as_str().to_string(),
        managed_runtime_lifecycle_state: lifecycle.to_string(),
        portable: crate::process::runtime::portable_mode_active(),
        native_gateway: inner.native_gateway.is_some(),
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
    let (api_base_url, current_token, mode) = {
        let inner = state.inner.lock()?;
        (
            inner.api_base_url.clone(),
            inner.session_token.clone(),
            inner.connection_mode,
        )
    };

    // Remote tokens are static (Settings or env), never rotated by a local
    // dashboard restart — return the current connection unchanged instead of
    // scraping the remote's HTML for a token it doesn't embed.
    if mode == crate::connection::ConnectionMode::Remote {
        let inner = state.inner.lock()?;
        return Ok(RefreshGatewayResult {
            gateway_url: inner.gateway_url.clone(),
            session_token: inner.session_token.clone(),
        });
    }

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

    let fresh_url = build_gateway_url(&api_base_url, fresh_token.as_deref());

    {
        let mut inner = state.inner.lock()?;
        inner.gateway_url = fresh_url.clone();
        inner.session_token = fresh_token.clone();
    }

    Ok(RefreshGatewayResult {
        gateway_url: fresh_url,
        session_token: fresh_token,
    })
}

#[cfg(test)]
mod reported_phase_tests {
    use super::{is_backend_restarting, reported_phase};
    use crate::connection::ConnectionMode;
    use crate::desktop_control::ManagedRuntimeDesiredState;
    use crate::gateway_watchdog::Phase;
    use pretty_assertions::assert_eq;

    #[test]
    fn off_with_bot_profiles_is_starting_until_the_watchdog_decides() {
        assert_eq!(reported_phase(Phase::Off, || true), Phase::Starting);
        assert_eq!(reported_phase(Phase::Off, || false), Phase::Off);
    }

    #[test]
    fn a_decided_phase_is_reported_as_is_without_scanning_profiles() {
        for phase in [
            Phase::Starting,
            Phase::Running,
            Phase::Paused,
            Phase::Stopped,
        ] {
            assert_eq!(
                reported_phase(phase, || panic!("profiles scanned for {phase:?}")),
                phase
            );
        }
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
