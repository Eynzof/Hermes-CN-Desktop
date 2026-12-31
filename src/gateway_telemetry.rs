//! One status poll for the tray and background page. Only the supervisor
//! may recover a process. Messaging changes go to the verified live owner.

use crate::connection::ConnectionMode;
use crate::desktop_control::ManagedRuntimeDesiredState;
use crate::error::AppError;
use crate::process::{
    gateway_control::NativeGatewayClient, lifecycle, managed_gateway::ManagedGatewayMeta,
    process_util,
};
use crate::state::AppState;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};
use tokio::sync::Notify;

const POLL_INTERVAL: Duration = Duration::from_secs(10);
const HTTP_TIMEOUT: Duration = Duration::from_secs(15);
static WAKE: LazyLock<Notify> = LazyLock::new(Notify::new);

pub fn trigger_wake(reason: &str) {
    log::debug!("Refreshing managed Gateway status ({reason})");
    WAKE.notify_one();
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    #[default]
    Off,
    Starting,
    Running,
    Paused,
    Stopped,
}

pub fn phase() -> Phase {
    let phase = LIVE_TELEMETRY
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .phase;
    if phase != Phase::Off && crate::supervisor::is_paused() {
        Phase::Paused
    } else {
        phase
    }
}

pub(crate) fn clear() {
    let mut live = LIVE_TELEMETRY.lock().unwrap_or_else(|e| e.into_inner());
    *live = LiveTelemetry {
        update_available_version: live.update_available_version.take(),
        last_wake_at_ms: live.last_wake_at_ms,
        last_wake_reason: live.last_wake_reason.take(),
        ..Default::default()
    };
}

/// A host response can mix bare platform IDs with profile:platform keys.
pub(crate) fn platform_id(key: &str) -> &str {
    key.split_once(':')
        .filter(|(profile, platform)| {
            crate::profile_name::is_valid_profile_name(profile)
                && !platform.is_empty()
                && !platform.contains(':')
        })
        .map_or(key, |(_, platform)| platform)
}

/// Snapshot of a single messaging platform's live connection state from `/api/status`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformConnectionSummary {
    pub id: String,
    pub state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
}

impl PlatformConnectionSummary {
    fn connected(&self) -> bool {
        matches!(
            self.state.to_ascii_lowercase().as_str(),
            "connected" | "running" | "ready" | "online"
        )
    }
}

/// Live telemetry refreshed by `gateway_telemetry` on its existing 10s `/api/status`
/// poll (zero additional polling) and shared with the tray menu and `/background`.
#[derive(Debug, Clone, Default)]
pub struct LiveTelemetry {
    phase: Phase,
    pub gateway_running: bool,
    pub gateway_state: String,
    pub gateway_pid: Option<u32>,
    pub platforms: BTreeMap<String, PlatformConnectionSummary>,
    pub active_sessions: u32,
    pub active_agents: u32,
    pub gateway_restarting: bool,
    pub update_available_version: Option<String>,
    pub last_status_at_ms: Option<u64>,
    pub last_wake_at_ms: Option<u64>,
    pub last_wake_reason: Option<String>,
}

impl LiveTelemetry {
    pub fn connected_platform_ids(&self) -> Vec<String> {
        self.platforms
            .values()
            .filter(|p| p.connected())
            .map(|p| p.id.clone())
            .collect()
    }
}

static LIVE_TELEMETRY: LazyLock<Mutex<LiveTelemetry>> =
    LazyLock::new(|| Mutex::new(LiveTelemetry::default()));

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Extract live gateway/platform telemetry from a Core `/api/status` JSON payload.
pub fn parse_status_telemetry(
    status: &Value,
) -> (
    bool,
    String,
    Option<u32>,
    BTreeMap<String, PlatformConnectionSummary>,
    u32,
    u32,
) {
    let gateway_running = status
        .get("gateway_running")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let gateway_state = status
        .get("gateway_state")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let gateway_pid = status
        .get("gateway_pid")
        .and_then(Value::as_u64)
        .and_then(|pid| u32::try_from(pid).ok());
    let active_sessions = status
        .get("active_sessions")
        .and_then(Value::as_u64)
        .and_then(|n| u32::try_from(n).ok())
        .unwrap_or(0);
    let active_agents = status
        .get("active_agents")
        .and_then(Value::as_u64)
        .and_then(|n| u32::try_from(n).ok())
        .unwrap_or(0);

    let mut platforms = BTreeMap::<String, PlatformConnectionSummary>::new();
    if let Some(map) = status.get("gateway_platforms").and_then(Value::as_object) {
        for (key, entry) in map {
            let id = platform_id(key).to_ascii_lowercase();
            // Show each platform once. A disconnected sibling must not
            // hide a running bot on another served profile.
            if platforms
                .get(&id)
                .is_some_and(PlatformConnectionSummary::connected)
            {
                continue;
            }
            let state = entry
                .get("state")
                .and_then(Value::as_str)
                .unwrap_or("unknown")
                .to_string();
            let error_code = entry
                .get("error_code")
                .and_then(Value::as_str)
                .map(str::to_string);
            let error_message = entry
                .get("error_message")
                .and_then(Value::as_str)
                .map(str::to_string);
            platforms.insert(
                id.clone(),
                PlatformConnectionSummary {
                    id,
                    state,
                    error_code,
                    error_message,
                },
            );
        }
    }

    (
        gateway_running,
        gateway_state,
        gateway_pid,
        platforms,
        active_sessions,
        active_agents,
    )
}

fn apply_status(live: &mut LiveTelemetry, status: &Value) {
    let (gateway_running, gateway_state, gateway_pid, platforms, active_sessions, active_agents) =
        parse_status_telemetry(status);
    live.phase = match gateway_state.as_str() {
        "starting" => Phase::Starting,
        "stopped" => Phase::Stopped,
        _ if gateway_running => Phase::Running,
        _ => Phase::Starting,
    };
    live.gateway_running = gateway_running;
    live.gateway_state = gateway_state;
    live.gateway_pid = gateway_pid;
    live.platforms = platforms;
    live.active_sessions = active_sessions;
    live.active_agents = active_agents;
    live.last_status_at_ms = Some(now_ms());
}

pub fn set_gateway_restarting(app: &AppHandle, restarting: bool) {
    {
        let mut live = LIVE_TELEMETRY
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        live.gateway_restarting = restarting;
    }
    crate::tray::sync_menu_from_runtime(app);
}

pub fn set_update_available_version(app: &AppHandle, version: Option<String>) {
    {
        let mut live = LIVE_TELEMETRY
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if live.update_available_version == version {
            return;
        }
        live.update_available_version = version;
    }
    crate::tray::sync_menu_from_runtime(app);
}

pub fn note_wake_event(reason: &str) {
    let mut live = LIVE_TELEMETRY
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    live.last_wake_at_ms = Some(now_ms());
    live.last_wake_reason = Some(reason.to_string());
}

pub fn live_telemetry() -> LiveTelemetry {
    LIVE_TELEMETRY
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}

static CLIENT: LazyLock<reqwest::Client> = LazyLock::new(|| {
    reqwest::Client::builder()
        .timeout(HTTP_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .build()
        .expect("valid gateway telemetry HTTP client")
});

pub(crate) async fn fetch_status(
    native: &NativeGatewayClient,
    profile: &str,
) -> Result<Value, String> {
    request_status(native, Some(profile)).await
}

async fn request_status(
    native: &NativeGatewayClient,
    profile: Option<&str>,
) -> Result<Value, String> {
    let api_base = &native.endpoint().api_origin;
    let path = match profile {
        Some(name) => format!("/api/status?profile={}", urlencoding::encode(name)),
        None => "/api/status".into(),
    };
    let ticket = native
        .mint_ticket(
            crate::process::gateway_control::GatewayTicketPurpose::NativeHttp,
            profile,
            Duration::from_secs(3),
        )
        .await
        .map_err(|err| err.to_string())?;
    let url = format!("{}{}", api_base.trim_end_matches('/'), path);
    let resp = CLIENT
        .get(url)
        .header("X-Hermes-Gateway-Ticket", ticket)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("{path} -> HTTP {}", resp.status()));
    }
    resp.json::<Value>().await.map_err(|e| e.to_string())
}

/// The tray, quit confirmation and sleep guard need host activity. A parked
/// active profile cannot mint a scoped ticket, and even ?profile=default
/// excludes the other profiles' platforms from Core's aggregate.
pub(crate) async fn poll(state: &AppState) -> Option<bool> {
    let (generation, native) = {
        let inner = state.inner.lock().ok()?;
        if inner.connection_mode != ConnectionMode::Managed
            || inner.dashboard_restart_in_flight
            || inner.app_update_in_flight
        {
            return None;
        }
        (inner.backend_generation, inner.native_gateway.clone()?)
    };
    let result = request_status(&native, None).await;
    let inner = state.inner.lock().ok()?;
    if inner.backend_generation != generation
        || inner.connection_mode != ConnectionMode::Managed
        || inner.dashboard_restart_in_flight
        || inner.app_update_in_flight
        || !inner
            .native_gateway
            .as_ref()
            .is_some_and(|n| Arc::ptr_eq(n, &native))
    {
        return None;
    }
    let mut live = LIVE_TELEMETRY.lock().unwrap_or_else(|e| e.into_inner());
    match result {
        Ok(status) => apply_status(&mut live, &status),
        Err(err) => {
            log::debug!("Managed Gateway status unavailable: {err}");
            live.phase = Phase::Starting;
            live.gateway_running = false;
            live.gateway_state.clear();
            live.gateway_pid = None;
            live.platforms.clear();
        }
    }
    Some(live.gateway_running)
}

pub async fn watch_managed_gateway(app: AppHandle) {
    let mut ticker = tokio::time::interval(POLL_INTERVAL);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = ticker.tick() => {}
            _ = WAKE.notified() => {}
        }
        if process_util::app_exiting() {
            return;
        }
        if crate::desktop_control::read().managed_runtime_desired_state
            != ManagedRuntimeDesiredState::Running
        {
            continue;
        }
        if let Some(running) = poll(&app.state::<AppState>()).await {
            crate::prevent_sleep::sync_runtime_activity(
                crate::background::current_active_task_count(),
                running,
            );
            crate::tray::sync_menu_from_runtime(&app);
        }
    }
}

async fn serve_parked_profile(
    meta: &ManagedGatewayMeta,
    home: &Path,
    profile: &str,
) -> Result<(), AppError> {
    // Unparking must only touch a real directory inside the verified home.
    let parent = meta
        .gateway_home
        .canonicalize()
        .map_err(|e| AppError::FileError("无法访问内核数据目录".into()).with_raw(e))?;
    if home.canonicalize().ok() != Some(parent.join("profiles").join(profile)) {
        return Err(AppError::InvalidRequest("无法核实托管档案目录".into()));
    }
    let marker = home.join("gateway.parked");
    match std::fs::remove_file(marker) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(AppError::FileError(format!("无法恢复档案：{e}"))),
    }
    for attempt in 0..6 {
        let reply = lifecycle::checked_request(
            meta,
            "serve-profile",
            json!({"name":profile,"follow":attempt>0}),
        )
        .await
        .map_err(|e| AppError::RuntimeUnavailable(e.to_string()))?;
        if reply["pending"] == true {
            continue;
        }
        if reply["served"] == profile
            || reply["served_profiles"]
                .as_array()
                .is_some_and(|ps| ps.iter().any(|p| p == profile))
        {
            return Ok(());
        }
        // A concurrent rescan may already have served the profile.
        break;
    }
    // Reconcile verifies that the actual target home is served.
    Ok(())
}

/// Reconcile only the requested home. The caller supplies the operation's
/// context for errors. This control operation never launches a gateway.
pub(crate) async fn reconcile_profile(
    state: &AppState,
    expected_home: &str,
) -> Result<bool, AppError> {
    let (meta, profile) = {
        let inner = state.inner.lock()?;
        crate::connection::require_managed_mode(inner.connection_mode, "恢复档案服务")?;
        if inner.hermes_home != expected_home
            || inner.dashboard_restart_in_flight
            || inner.app_update_in_flight
        {
            return Err(AppError::ProfileSwitchInFlight);
        }
        let meta = inner
            .dashboard_handle
            .as_ref()
            .and_then(|h| h.managed_gateway.clone())
            .ok_or(AppError::NotReady)?;
        (meta, inner.current_profile.clone())
    };
    let home = Path::new(expected_home);
    if profile != "default" {
        if !crate::profile_name::is_valid_profile_name(&profile)
            || home != meta.gateway_home.join("profiles").join(&profile)
        {
            return Err(AppError::InvalidRequest("档案目录与内置内核不匹配".into()));
        }
        serve_parked_profile(&meta, home, &profile).await?;
    } else if home != meta.gateway_home {
        return Err(AppError::InvalidRequest("档案目录与内置内核不匹配".into()));
    }
    let reply =
        lifecycle::checked_request(&meta, "reconcile-platforms", json!({"home":expected_home}))
            .await
            .map_err(|err| AppError::RuntimeUnavailable(err.to_string()))?;
    trigger_wake("reconcile-platforms");
    if reply["applied"] != true || reply.get("profile").is_some_and(|p| p != &profile) {
        return Err(AppError::RuntimeUnavailable(
            "网关未确认当前档案的服务状态，请检查档案和配置文件。".into(),
        ));
    }
    Ok(reply["pending"] == true)
}

pub(crate) async fn restart_for_messaging(
    state: &AppState,
    expected_home: &str,
) -> Result<String, AppError> {
    let pending = reconcile_profile(state, expected_home)
        .await
        .map_err(|err| match err {
            AppError::RuntimeUnavailable(detail) => AppError::RuntimeUnavailable(format!(
                "消息平台配置已保存，网关未确认应用：{detail}"
            )),
            other => other,
        })?;
    Ok(if pending {
        "网关正在应用消息平台配置。"
    } else {
        "网关已应用消息平台配置。"
    }
    .into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parses_status_telemetry_platforms_and_counts() {
        let payload = serde_json::json!({
            "gateway_running": true,
            "gateway_state": "running",
            "gateway_pid": 4242,
            "active_sessions": 3,
            "active_agents": 1,
            "gateway_platforms": {
                "feishu": { "state": "connected", "error_code": null, "error_message": null },
                "weixin": { "state": "connecting", "error_code": null, "error_message": null }
            }
        });
        let (running, state, pid, platforms, sessions, agents) = parse_status_telemetry(&payload);
        assert!(running);
        assert_eq!(state, "running");
        assert_eq!(pid, Some(4242));
        assert_eq!(sessions, 3);
        assert_eq!(agents, 1);
        assert_eq!(platforms.len(), 2);
        assert_eq!(platforms["feishu"].state, "connected");
        assert_eq!(platforms["weixin"].state, "connecting");
    }

    #[test]
    fn rolls_up_each_platform_once_and_preserves_connected_peers() {
        let mut live = LiveTelemetry::default();
        apply_status(
            &mut live,
            &json!({
                "gateway_running": true, "gateway_platforms": {
                    "feishu":{"state":"disconnected"},
                    "ops:feishu":{"state":"ready"},
                    "ops:wecom":{"state":"connected"},
                    "other:wecom":{"state":"error"},
                    "work:telegram":{"state":"starting"}
                }
            }),
        );
        assert_eq!(live.platforms.len(), 3);
        assert_eq!(live.connected_platform_ids(), ["feishu", "wecom"]);
        assert_eq!(live.platforms["telegram"].id, "telegram");
        assert_eq!(
            crate::background::platform_display_name("ops:wecom"),
            "企微"
        );
    }

    #[test]
    fn live_status_is_shared_by_tray_and_background() {
        let mut live = LiveTelemetry::default();
        apply_status(
            &mut live,
            &json!({"gateway_running":true, "active_agents":2,
            "gateway_platforms":{"weixin":{"state":"connected"}}}),
        );
        assert_eq!(live.phase, Phase::Running);
        assert_eq!(live.active_agents, 2);
        assert_eq!(live.connected_platform_ids(), ["weixin"]);
        apply_status(
            &mut live,
            &json!({"gateway_running":false,"gateway_state":"stopped"}),
        );
        assert_eq!(live.phase, Phase::Stopped);
        assert!(live.connected_platform_ids().is_empty());
    }

    #[tokio::test]
    async fn external_connections_cannot_control_messaging() {
        for mode in [ConnectionMode::Local, ConnectionMode::Remote] {
            let state = AppState::new();
            state.inner.lock().unwrap().connection_mode = mode;
            assert!(
                !crate::commands::gateway::start_group_gateway(&state)
                    .await
                    .unwrap()
                    .handled
            );
            assert!(restart_for_messaging(&state, "").await.is_err());
            assert!(poll(&state).await.is_none());
        }
    }
}
