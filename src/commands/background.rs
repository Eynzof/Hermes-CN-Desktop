//! Tauri commands backing the dedicated `/background` page, quit confirmation
//! dialog, cold-start tray routing, and OS/network wake-reconnect signals.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::autostart::AutostartStatus;
use crate::background::{
    self, BackgroundSettings, BackgroundSettingsPatch, BACKGROUND_SETTINGS_CHANGED_EVENT,
};
use crate::connection::ConnectionMode;
use crate::error::AppResult;
use crate::gateway_telemetry::PlatformConnectionSummary;
use crate::prevent_sleep::SleepGuardStatus;
use crate::state::AppState;
use crate::update_activity::Activity;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundDashboardStatus {
    pub connection_mode: String,
    pub running: bool,
    pub owns_process: bool,
    pub api_base_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub port: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kernel_version: Option<String>,
    pub auto_restart_count: u32,
    pub supervisor_paused: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundGatewayStatus {
    pub running: bool,
    pub state: String,
    pub watchdog_phase: crate::gateway_telemetry::Phase,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    pub restarting: bool,
    pub platforms: Vec<PlatformConnectionSummary>,
    pub active_sessions: u32,
    pub active_agents: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_status_at_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_wake_at_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_wake_reason: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundServiceSnapshot {
    pub settings: BackgroundSettings,
    pub dashboard: BackgroundDashboardStatus,
    pub gateway: BackgroundGatewayStatus,
    pub sleep_guard: SleepGuardStatus,
    pub autostart: AutostartStatus,
    pub active_turns: usize,
    /// `true` when the backend is running but live `/api/status` activity
    /// probing failed or omitted `active_agents`, so callers must treat active
    /// work as unknown and prompt fail-closed before restarting (#11).
    pub active_turns_unknown: bool,
    pub activities: Vec<Activity>,
    pub tray_available: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WakeReconnectResult {
    pub woken: bool,
    pub core_wake_acknowledged: bool,
    pub timestamp_ms: u64,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmQuitInput {
    #[serde(default)]
    pub dont_ask_again: bool,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelQuitInput {
    #[serde(default = "default_true")]
    pub keep_in_background: bool,
}

fn default_true() -> bool {
    true
}

fn hermes_home_of(state: &State<'_, AppState>) -> AppResult<String> {
    let inner = state.inner.lock()?;
    Ok(inner.hermes_home.clone())
}

/// Result of probing live Gateway `/api/status` for active agent turns (#11).
/// Never collapses a failed/incomplete probe on a running backend to `0`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LiveActivityProbe {
    Known(usize),
    Unknown,
}

/// Probe live Gateway `/api/status` (bounded 1.5s timeout) so callers checking
/// before a managed restart observe fresh browser Webapp / IM active turns
/// instead of waiting for the 10s telemetry poll (#11).
pub(crate) async fn probe_live_active_agents(state: &AppState) -> LiveActivityProbe {
    let (running, api_base_url, native_gateway, session_token) = {
        let Ok(inner) = state.inner.lock() else {
            return LiveActivityProbe::Unknown;
        };
        let running = inner.dashboard_handle.is_some() && !inner.api_base_url.trim().is_empty();
        if running
            && inner.connection_mode == ConnectionMode::Managed
            && inner.native_gateway.is_none()
        {
            return LiveActivityProbe::Unknown;
        }
        (
            running,
            inner.api_base_url.clone(),
            inner.native_gateway.clone(),
            inner.session_token.clone(),
        )
    };
    if !running || api_base_url.trim().is_empty() {
        return LiveActivityProbe::Known(0);
    }
    let Ok(client) = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(1500))
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
    else {
        return LiveActivityProbe::Unknown;
    };
    let url = format!("{}/api/status", api_base_url.trim_end_matches('/'));
    let mut req = client.get(url);
    if let Some(native) = native_gateway.as_ref() {
        let Ok(ticket) = native
            .mint_ticket(
                crate::process::gateway_control::GatewayTicketPurpose::NativeHttp,
                None,
                std::time::Duration::from_millis(1000),
            )
            .await
        else {
            return LiveActivityProbe::Unknown;
        };
        req = req.header("X-Hermes-Gateway-Ticket", ticket);
    } else if let Some(tok) = session_token.as_deref().filter(|t| !t.is_empty()) {
        req = req
            .header("Authorization", format!("Bearer {tok}"))
            .header("X-Hermes-Session-Token", tok);
    }
    let Ok(resp) = req.send().await else {
        return LiveActivityProbe::Unknown;
    };
    if !resp.status().is_success() {
        return LiveActivityProbe::Unknown;
    }
    let Ok(payload) = resp.json::<serde_json::Value>().await else {
        return LiveActivityProbe::Unknown;
    };
    parse_live_active_agents_payload(&payload)
}

fn parse_live_active_agents_payload(payload: &serde_json::Value) -> LiveActivityProbe {
    // Core M2 exposes `active_agents_known: false` whenever runtime state is
    // unreadable or unparseable instead of silently collapsing to 0 (#11).
    if payload
        .get("active_agents_known")
        .and_then(serde_json::Value::as_bool)
        == Some(false)
    {
        return LiveActivityProbe::Unknown;
    }
    match payload
        .get("active_agents")
        .and_then(serde_json::Value::as_u64)
    {
        Some(active_agents) => LiveActivityProbe::Known(active_agents as usize),
        None => LiveActivityProbe::Unknown,
    }
}

#[tauri::command]
pub async fn background_status(state: State<'_, AppState>) -> AppResult<BackgroundServiceSnapshot> {
    let (hermes_home, connection_mode, api_base_url, owns_process, running, pid, last_error) = {
        let inner = state.inner.lock()?;
        let owns = inner
            .dashboard_handle
            .as_ref()
            .is_some_and(|handle| handle.is_managed());
        let running = inner.dashboard_handle.is_some() && !inner.api_base_url.trim().is_empty();
        let pid = inner
            .dashboard_handle
            .as_ref()
            .and_then(|handle| handle.attached_pid);
        (
            inner.hermes_home.clone(),
            inner.connection_mode,
            inner.api_base_url.clone(),
            owns,
            running,
            pid,
            inner.last_runtime_error.clone(),
        )
    };

    let (live_agents_fresh, active_turns_unknown) = match probe_live_active_agents(&state).await {
        LiveActivityProbe::Known(n) => (n, false),
        LiveActivityProbe::Unknown => (0, true),
    };

    let kernel_version = if connection_mode == ConnectionMode::Managed {
        crate::process::runtime::read_current_record().map(|r| r.kernel_version)
    } else {
        None
    };
    let port = url::Url::parse(&api_base_url)
        .ok()
        .and_then(|u| u.port_or_known_default());

    let settings = background::read_settings(&hermes_home);
    let live = crate::gateway_telemetry::live_telemetry();
    let active_turns = background::total_active_turns().max(live_agents_fresh);
    let activities = crate::update_activity::snapshot().unwrap_or_default();
    let active_turns = active_turns.max(activities.len());
    let autostart = crate::autostart::status();
    let sleep_guard = crate::prevent_sleep::status();

    Ok(BackgroundServiceSnapshot {
        settings,
        dashboard: BackgroundDashboardStatus {
            connection_mode: connection_mode.as_str().to_string(),
            running,
            owns_process,
            api_base_url,
            port,
            pid,
            kernel_version,
            auto_restart_count: crate::supervisor::auto_restart_count(),
            supervisor_paused: crate::supervisor::is_paused(),
            last_error,
        },
        gateway: BackgroundGatewayStatus {
            running: live.gateway_running,
            state: live.gateway_state,
            watchdog_phase: crate::gateway_telemetry::phase(),
            pid: live.gateway_pid,
            restarting: live.gateway_restarting,
            platforms: live.platforms.into_values().collect(),
            active_sessions: live.active_sessions,
            active_agents: live.active_agents,
            last_status_at_ms: live.last_status_at_ms,
            last_wake_at_ms: live.last_wake_at_ms,
            last_wake_reason: live.last_wake_reason,
        },
        sleep_guard,
        autostart,
        active_turns,
        active_turns_unknown,
        activities,
        tray_available: crate::tray::is_installed(),
    })
}

#[tauri::command]
pub fn get_background_settings(state: State<'_, AppState>) -> AppResult<BackgroundSettings> {
    let hermes_home = hermes_home_of(&state)?;
    Ok(background::read_settings(&hermes_home))
}

#[tauri::command]
pub fn save_background_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    input: BackgroundSettingsPatch,
) -> AppResult<BackgroundSettings> {
    let hermes_home = hermes_home_of(&state)?;
    let updated = background::save_settings_patch(&hermes_home, input)?;
    let _ = app.emit(BACKGROUND_SETTINGS_CHANGED_EVENT, &updated);
    crate::tray::sync_menu_from_runtime(&app);
    Ok(updated)
}

#[tauri::command]
pub async fn background_wake_reconnect(app: AppHandle) -> AppResult<WakeReconnectResult> {
    crate::gateway_telemetry::note_wake_event("manual");
    crate::supervisor::trigger_wake();
    crate::gateway_telemetry::trigger_wake("manual");
    let ack = background::call_core_gateway_wake(&app).await;
    Ok(WakeReconnectResult {
        woken: true,
        core_wake_acknowledged: ack,
        timestamp_ms: crate::gateway_telemetry::now_ms(),
    })
}

#[tauri::command]
pub async fn background_notify_network_online(
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<bool> {
    let hermes_home = hermes_home_of(&state)?;
    if !background::read_settings(&hermes_home).wake_reconnect_enabled {
        return Ok(false);
    }
    crate::system_resume::trigger_backend_wake(&app, "network_online", false);
    Ok(true)
}

#[tauri::command]
pub fn background_request_quit(app: AppHandle) {
    background::request_explicit_quit(&app);
}

#[tauri::command]
pub fn background_confirm_quit(
    app: AppHandle,
    state: State<'_, AppState>,
    input: Option<ConfirmQuitInput>,
) -> AppResult<()> {
    if input.is_some_and(|i| i.dont_ask_again) {
        let hermes_home = hermes_home_of(&state)?;
        let updated = background::save_settings_patch(
            &hermes_home,
            BackgroundSettingsPatch {
                confirm_before_quit: Some(false),
                ..Default::default()
            },
        )?;
        let _ = app.emit(BACKGROUND_SETTINGS_CHANGED_EVENT, &updated);
    }
    background::request_unconditional_quit(&app);
    Ok(())
}

#[tauri::command]
pub fn background_cancel_quit(app: AppHandle, input: Option<CancelQuitInput>) {
    let keep = input.is_none_or(|i| i.keep_in_background);
    background::cancel_explicit_quit(&app, keep);
}

#[tauri::command]
pub fn take_pending_tray_route() -> Option<String> {
    crate::tray::take_pending_tray_route()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::DashboardHandle;

    #[tokio::test]
    async fn probe_live_active_agents_distinguishes_stopped_known_and_unknown() {
        let stopped = AppState::new();
        assert_eq!(
            probe_live_active_agents(&stopped).await,
            LiveActivityProbe::Known(0)
        );

        let (base_ok, _) = crate::kanban_exit::tests::fake_dashboard(|_| {
            (
                200,
                r#"{"active_agents":3,"gateway_running":true}"#.to_string(),
            )
        });
        let ok_state = AppState::new();
        {
            let mut inner = ok_state.inner.lock().unwrap();
            inner.api_base_url = base_ok.clone();
            inner.connection_mode = ConnectionMode::Local;
            inner.dashboard_handle = Some(DashboardHandle::local(base_ok, None));
        }
        assert_eq!(
            probe_live_active_agents(&ok_state).await,
            LiveActivityProbe::Known(3)
        );

        // Missing `active_agents` field on a running backend must report Unknown, never 0 (#11).
        let (base_missing, _) = crate::kanban_exit::tests::fake_dashboard(|_| {
            (200, r#"{"gateway_running":true}"#.to_string())
        });
        let missing_state = AppState::new();
        {
            let mut inner = missing_state.inner.lock().unwrap();
            inner.api_base_url = base_missing.clone();
            inner.connection_mode = ConnectionMode::Local;
            inner.dashboard_handle = Some(DashboardHandle::local(base_missing, None));
        }
        assert_eq!(
            probe_live_active_agents(&missing_state).await,
            LiveActivityProbe::Unknown
        );

        // HTTP 500 on a running backend must report Unknown, never 0 (#11).
        let (base_err, _) = crate::kanban_exit::tests::fake_dashboard(|_| (500, "{}".to_string()));
        let err_state = AppState::new();
        {
            let mut inner = err_state.inner.lock().unwrap();
            inner.api_base_url = base_err.clone();
            inner.connection_mode = ConnectionMode::Local;
            inner.dashboard_handle = Some(DashboardHandle::local(base_err, None));
        }
        assert_eq!(
            probe_live_active_agents(&err_state).await,
            LiveActivityProbe::Unknown
        );

        // Core degraded state (`active_agents: 0, active_agents_known: false`) must report Unknown (#11).
        let (base_degraded, _) = crate::kanban_exit::tests::fake_dashboard(|_| {
            (
                200,
                r#"{"active_agents":0,"active_agents_known":false,"gateway_running":true}"#
                    .to_string(),
            )
        });
        let degraded_state = AppState::new();
        {
            let mut inner = degraded_state.inner.lock().unwrap();
            inner.api_base_url = base_degraded.clone();
            inner.connection_mode = ConnectionMode::Local;
            inner.dashboard_handle = Some(DashboardHandle::local(base_degraded, None));
        }
        assert_eq!(
            probe_live_active_agents(&degraded_state).await,
            LiveActivityProbe::Unknown
        );
    }
}
