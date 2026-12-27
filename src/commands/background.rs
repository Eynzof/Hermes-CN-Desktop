//! Tauri commands backing the dedicated `/background` page, quit confirmation
//! dialog, cold-start tray routing, and OS/network wake-reconnect signals.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::autostart::AutostartStatus;
use crate::background::{
    self, BackgroundSettings, BackgroundSettingsPatch, PlatformConnectionSummary,
    BACKGROUND_SETTINGS_CHANGED_EVENT,
};
use crate::connection::ConnectionMode;
use crate::error::AppResult;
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
    pub watchdog_phase: crate::gateway_watchdog::Phase,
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

#[tauri::command]
pub async fn background_status(state: State<'_, AppState>) -> AppResult<BackgroundServiceSnapshot> {
    let (hermes_home, connection_mode, api_base_url, owns_process, running, pid, last_error) = {
        let inner = state.inner.lock()?;
        let owns = inner
            .dashboard_handle
            .as_ref()
            .is_some_and(|handle| handle.owns_process);
        let running = inner.dashboard_handle.is_some() && !inner.api_base_url.trim().is_empty();
        let pid = inner.dashboard_handle.as_ref().and_then(|handle| {
            handle
                .child
                .as_ref()
                .map(|c| c.id())
                .or(handle.attached_pid)
        });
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

    let kernel_version = if connection_mode == ConnectionMode::Managed {
        crate::process::runtime::read_current_record().map(|r| r.kernel_version)
    } else {
        None
    };
    let port = url::Url::parse(&api_base_url)
        .ok()
        .and_then(|u| u.port_or_known_default());

    let settings = background::read_settings(&hermes_home);
    let live = background::live_telemetry();
    let active_turns = crate::turn_notify::active_turn_count();
    let activities = crate::update_activity::snapshot().unwrap_or_default();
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
            watchdog_phase: crate::gateway_watchdog::phase(),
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
    background::note_wake_event("manual");
    crate::supervisor::trigger_wake();
    crate::gateway_watchdog::trigger_wake("manual");
    let ack = background::call_core_gateway_wake(&app).await;
    Ok(WakeReconnectResult {
        woken: true,
        core_wake_acknowledged: ack,
        timestamp_ms: background::now_ms(),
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
