//! Background daemon settings, live status snapshot, and quit coordination.
//!
//! Centralizes the desktop app's always-on background lifecycle:
//! - Persisted preferences in `ui_store` KV (close-to-tray behavior, power
//!   sleep-guard toggles, wake reconnect toggle, quit confirmation toggle, and
//!   one-shot hint flags).
//! - Shared live telemetry populated by `gateway_watchdog` (reusing its existing
//!   10s `/api/status` poll with zero extra HTTP polling).
//! - Explicit quit coordination so window close (`×`/`⌘W`) and macOS `⌘Q`
//!   keep the background daemon alive by default while tray "停止后台服务并完全退出"
//!   (and NSIS `quit-request.json` / OS `WM_ENDSESSION`) perform a clean full exit.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

use crate::error::AppResult;
use crate::prevent_sleep::SleepPolicy;
use crate::state::{AppState, DashboardJobHandle};
use crate::ui_store::{self, UiStoreSetKvInput};

pub const KV_CLOSE_TO_TRAY_HINT_SHOWN: &str = "desktop.closeToTrayHintShown";
pub const KV_CMD_Q_HINT_SHOWN: &str = "desktop.cmdQHintShown";
pub const KV_CLOSE_BEHAVIOR: &str = "desktop.background.closeBehavior";
pub const KV_PREVENT_APP_NAP: &str = "desktop.background.preventAppNap";
pub const KV_PREVENT_SLEEP_DURING_WORK: &str = "desktop.background.preventSleepDuringWork";
pub const KV_PREVENT_SLEEP_ON_AC_GATEWAY: &str = "desktop.background.preventSleepOnAcGateway";
pub const KV_WAKE_RECONNECT_ENABLED: &str = "desktop.background.wakeReconnectEnabled";
pub const KV_CONFIRM_BEFORE_QUIT: &str = "desktop.background.confirmBeforeQuit";

pub const QUIT_CONFIRM_EVENT: &str = "quit-confirm-requested";
pub const BACKGROUND_SETTINGS_CHANGED_EVENT: &str = "background-settings-changed";
pub const AUTOSTART_CHANGED_EVENT: &str = "autostart-changed";

/// How closing the main window (and macOS `⌘Q`) behaves.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum CloseWindowBehavior {
    /// Default: closing main window or pressing macOS `⌘Q` keeps Dashboard +
    /// IM gateways + Cron + Watchdog running in the menu bar / system tray.
    #[default]
    KeepBackground,
    /// Closing the window hides it to tray, while `⌘Q` enters the quit flow.
    HideOnly,
    /// Closing the window enters the quit flow (subject to quit confirmation).
    QuitAll,
}

impl CloseWindowBehavior {
    pub fn as_str(self) -> &'static str {
        match self {
            CloseWindowBehavior::KeepBackground => "keep-background",
            CloseWindowBehavior::HideOnly => "hide-only",
            CloseWindowBehavior::QuitAll => "quit-all",
        }
    }

    pub fn from_str_lossy(value: &str) -> Self {
        match value.trim().to_ascii_lowercase().as_str() {
            "hide-only" | "hide_only" => CloseWindowBehavior::HideOnly,
            "quit-all" | "quit_all" | "quit" => CloseWindowBehavior::QuitAll,
            _ => CloseWindowBehavior::KeepBackground,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundSettings {
    pub close_behavior: CloseWindowBehavior,
    pub prevent_app_nap: bool,
    pub prevent_sleep_during_work: bool,
    pub prevent_sleep_on_ac_gateway: bool,
    pub wake_reconnect_enabled: bool,
    pub confirm_before_quit: bool,
}

impl Default for BackgroundSettings {
    fn default() -> Self {
        Self {
            close_behavior: CloseWindowBehavior::KeepBackground,
            prevent_app_nap: true,
            prevent_sleep_during_work: true,
            prevent_sleep_on_ac_gateway: false,
            wake_reconnect_enabled: true,
            confirm_before_quit: true,
        }
    }
}

impl BackgroundSettings {
    pub fn sleep_policy(&self) -> SleepPolicy {
        SleepPolicy {
            prevent_app_nap: self.prevent_app_nap,
            prevent_sleep_during_work: self.prevent_sleep_during_work,
            prevent_sleep_on_ac_gateway: self.prevent_sleep_on_ac_gateway,
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundSettingsPatch {
    pub close_behavior: Option<CloseWindowBehavior>,
    pub prevent_app_nap: Option<bool>,
    pub prevent_sleep_during_work: Option<bool>,
    pub prevent_sleep_on_ac_gateway: Option<bool>,
    pub wake_reconnect_enabled: Option<bool>,
    pub confirm_before_quit: Option<bool>,
}

fn read_bool_with_default(hermes_home: &str, key: &str, default: bool) -> bool {
    if hermes_home.trim().is_empty() {
        return default;
    }
    match ui_store::kv_value(hermes_home, key) {
        Ok(Some(Value::Bool(b))) => b,
        Ok(Some(Value::String(s))) => match s.trim().to_ascii_lowercase().as_str() {
            "true" | "1" | "on" => true,
            "false" | "0" | "off" => false,
            _ => default,
        },
        _ => default,
    }
}

pub fn read_settings(hermes_home: &str) -> BackgroundSettings {
    if hermes_home.trim().is_empty() {
        return BackgroundSettings::default();
    }
    let close_behavior = match ui_store::kv_value(hermes_home, KV_CLOSE_BEHAVIOR) {
        Ok(Some(Value::String(raw))) => CloseWindowBehavior::from_str_lossy(&raw),
        _ => CloseWindowBehavior::KeepBackground,
    };
    BackgroundSettings {
        close_behavior,
        prevent_app_nap: read_bool_with_default(hermes_home, KV_PREVENT_APP_NAP, true),
        prevent_sleep_during_work: read_bool_with_default(
            hermes_home,
            KV_PREVENT_SLEEP_DURING_WORK,
            true,
        ),
        prevent_sleep_on_ac_gateway: read_bool_with_default(
            hermes_home,
            KV_PREVENT_SLEEP_ON_AC_GATEWAY,
            false,
        ),
        wake_reconnect_enabled: read_bool_with_default(
            hermes_home,
            KV_WAKE_RECONNECT_ENABLED,
            true,
        ),
        confirm_before_quit: read_bool_with_default(hermes_home, KV_CONFIRM_BEFORE_QUIT, true),
    }
}

pub fn save_settings_patch(
    hermes_home: &str,
    patch: BackgroundSettingsPatch,
) -> AppResult<BackgroundSettings> {
    if let Some(value) = patch.close_behavior {
        ui_store::set_kv(
            hermes_home,
            UiStoreSetKvInput {
                key: KV_CLOSE_BEHAVIOR.to_string(),
                value: Value::String(value.as_str().to_string()),
                profile: None,
            },
        )?;
    }
    for (key, value) in [
        (KV_PREVENT_APP_NAP, patch.prevent_app_nap),
        (
            KV_PREVENT_SLEEP_DURING_WORK,
            patch.prevent_sleep_during_work,
        ),
        (
            KV_PREVENT_SLEEP_ON_AC_GATEWAY,
            patch.prevent_sleep_on_ac_gateway,
        ),
        (KV_WAKE_RECONNECT_ENABLED, patch.wake_reconnect_enabled),
        (KV_CONFIRM_BEFORE_QUIT, patch.confirm_before_quit),
    ] {
        if let Some(b) = value {
            ui_store::set_kv(
                hermes_home,
                UiStoreSetKvInput {
                    key: key.to_string(),
                    value: Value::Bool(b),
                    profile: None,
                },
            )?;
        }
    }
    let next = read_settings(hermes_home);
    crate::prevent_sleep::apply_policy(next.sleep_policy());
    Ok(next)
}

/// Check and mark a one-shot hint flag in `ui_store` KV. Returns `true` only on
/// the first trigger (when it was previously unset/false).
pub fn claim_one_shot_hint(hermes_home: &str, key: &str) -> bool {
    if hermes_home.trim().is_empty() {
        return false;
    }
    if read_bool_with_default(hermes_home, key, false) {
        return false;
    }
    let _ = ui_store::set_kv(
        hermes_home,
        UiStoreSetKvInput {
            key: key.to_string(),
            value: Value::Bool(true),
            profile: None,
        },
    );
    true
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

/// Live telemetry refreshed by `gateway_watchdog` on its existing 10s `/api/status`
/// poll (zero additional polling) and shared with the tray menu and `/background`.
#[derive(Debug, Clone, Default)]
pub struct LiveTelemetry {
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
            .filter(|p| {
                matches!(
                    p.state.to_ascii_lowercase().as_str(),
                    "connected" | "running" | "ready" | "online"
                )
            })
            .map(|p| p.id.clone())
            .collect()
    }
}

static LIVE_TELEMETRY: LazyLock<Mutex<LiveTelemetry>> =
    LazyLock::new(|| Mutex::new(LiveTelemetry::default()));

/// Windows Job Object handles for gateways spawned by `spawn_managed_gateway_process`.
/// Kept alive until clean app exit so an unclean desktop crash automatically
/// reaps its managed gateway child tree.
static GATEWAY_JOBS: LazyLock<Mutex<Vec<DashboardJobHandle>>> =
    LazyLock::new(|| Mutex::new(Vec::new()));

pub fn register_gateway_job(job: DashboardJobHandle) {
    let mut jobs = GATEWAY_JOBS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    // Bound retained old handles (replacing the previous one keeps memory bounded
    // while keeping the latest spawned gateway bound to the desktop lifetime).
    if jobs.len() >= 4 {
        jobs.remove(0);
    }
    jobs.push(job);
}

pub fn release_gateway_jobs() {
    let mut jobs = GATEWAY_JOBS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    jobs.clear();
}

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

    let mut platforms = BTreeMap::new();
    if let Some(map) = status.get("gateway_platforms").and_then(Value::as_object) {
        for (id, entry) in map {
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
                    id: id.clone(),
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

pub fn update_from_status(app: &AppHandle, status: &Value) {
    let (gateway_running, gateway_state, gateway_pid, platforms, active_sessions, active_agents) =
        parse_status_telemetry(status);
    {
        let mut live = LIVE_TELEMETRY
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        live.gateway_running = gateway_running;
        live.gateway_state = gateway_state;
        live.gateway_pid = gateway_pid;
        live.platforms = platforms;
        live.active_sessions = active_sessions;
        live.active_agents = active_agents;
        live.last_status_at_ms = Some(now_ms());
    }
    let active_tasks = current_active_task_count();
    crate::prevent_sleep::sync_runtime_activity(active_tasks, gateway_running);
    crate::tray::sync_menu_from_runtime(app);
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

/// Total active conversation/agent turns across native Desktop WS relay,
/// Gateway-wide `/api/status` telemetry (`active_agents`, covering browser
/// Webapp & IM turns), and Core `update_activity` entries (#11).
pub fn total_active_turns() -> usize {
    let relay_turns = crate::turn_notify::active_turn_count();
    let gateway_agents = live_telemetry().active_agents as usize;
    relay_turns.max(gateway_agents)
}

/// Total running background tasks visible to Rust (active turns via WS relay
/// or Gateway `/api/status` plus Core `update_activity` entries such as
/// cron/kanban/chat tasks).
pub fn current_active_task_count() -> usize {
    let turn_count = total_active_turns();
    let kernel_count = crate::update_activity::snapshot()
        .map(|items| items.len())
        .unwrap_or(0);
    turn_count.max(kernel_count)
}

// ── Explicit quit coordination ─────────────────────────────────────────────

static EXPLICIT_QUIT_REQUESTED: AtomicBool = AtomicBool::new(false);
static QUIT_CONFIRM_REOPENED_FROM_TRAY: AtomicBool = AtomicBool::new(false);

pub fn is_explicit_quit_requested() -> bool {
    EXPLICIT_QUIT_REQUESTED.load(Ordering::SeqCst)
}

pub fn mark_explicit_quit_requested() {
    EXPLICIT_QUIT_REQUESTED.store(true, Ordering::SeqCst);
}

#[cfg(test)]
pub(crate) fn reset_explicit_quit_for_tests() {
    EXPLICIT_QUIT_REQUESTED.store(false, Ordering::SeqCst);
    QUIT_CONFIRM_REOPENED_FROM_TRAY.store(false, Ordering::SeqCst);
}

/// Unconditionally exit the application (tray confirmed exit, NSIS quit signal,
/// fatal error, etc.).
pub fn request_unconditional_quit(app: &AppHandle) {
    mark_explicit_quit_requested();
    app.exit(0);
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuitConfirmPayload {
    pub active_turns: usize,
    pub active_tasks: usize,
    pub gateway_running: bool,
    pub connected_platforms: Vec<String>,
    pub reopened_from_tray: bool,
}

/// Pure decision helper: whether explicit quit needs a confirmation prompt.
pub fn should_confirm_quit(
    confirm_before_quit: bool,
    active_turns: usize,
    active_tasks: usize,
    gateway_running: bool,
) -> bool {
    confirm_before_quit && (active_turns > 0 || active_tasks > 0 || gateway_running)
}

/// Entry point for tray "停止后台服务并完全退出" or `QuitAll` window close.
/// Exits immediately if confirmation is disabled or nothing active is running;
/// otherwise surfaces the main window and emits `quit-confirm-requested` so the
/// user can choose `[继续留在后台（推荐）]` or `[停止后台并完全退出]` with a
/// "下次不再提示" checkbox.
pub fn request_explicit_quit(app: &AppHandle) {
    let hermes_home = app
        .state::<AppState>()
        .inner
        .lock()
        .map(|inner| inner.hermes_home.clone())
        .unwrap_or_default();
    let settings = read_settings(&hermes_home);
    let live = live_telemetry();
    let active_turns = crate::turn_notify::active_turn_count();
    let active_tasks = current_active_task_count();
    let gateway_running = live.gateway_running
        || crate::gateway_watchdog::phase() == crate::gateway_watchdog::Phase::Running;

    if !should_confirm_quit(
        settings.confirm_before_quit,
        active_turns,
        active_tasks,
        gateway_running,
    ) {
        request_unconditional_quit(app);
        return;
    }

    let was_hidden = crate::tray::main_window_hidden_to_tray();
    QUIT_CONFIRM_REOPENED_FROM_TRAY.store(was_hidden, Ordering::SeqCst);

    if app
        .get_webview_window(crate::tray::MAIN_WINDOW_LABEL)
        .is_some()
    {
        crate::tray::show_main_window(app);
        let payload = QuitConfirmPayload {
            active_turns,
            active_tasks,
            gateway_running,
            connected_platforms: live.connected_platform_ids(),
            reopened_from_tray: was_hidden,
        };
        if let Err(err) = app.emit(QUIT_CONFIRM_EVENT, payload) {
            log::warn!("Failed to emit {QUIT_CONFIRM_EVENT}; exiting directly: {err}");
            request_unconditional_quit(app);
        }
    } else {
        request_unconditional_quit(app);
    }
}

/// If the user chose "继续留在后台（推荐）" in the quit confirmation modal and
/// the main window was hidden before the quit click, tuck it back into the tray.
pub fn cancel_explicit_quit(app: &AppHandle, keep_in_background: bool) {
    let was_hidden = QUIT_CONFIRM_REOPENED_FROM_TRAY.swap(false, Ordering::SeqCst);
    if keep_in_background && was_hidden {
        if let Some(window) = app.get_webview_window(crate::tray::MAIN_WINDOW_LABEL) {
            crate::tray::hide_webview_window_to_tray(&window);
        }
    }
}

/// Trigger best-effort Core `POST /api/gateway/wake` to reset IM long-connection
/// backoff (Feishu/WeChat/DingTalk/QQ). Older kernels returning 404 are silently
/// ignored.
pub async fn call_core_gateway_wake(app: &AppHandle) -> bool {
    let (api_base, token, native_gateway) = match app.state::<AppState>().inner.lock() {
        Ok(inner) => (
            inner.api_base_url.clone(),
            inner.session_token.clone(),
            inner.native_gateway.clone(),
        ),
        Err(_) => return false,
    };
    if api_base.trim().is_empty() {
        return false;
    }
    let url = format!("{}/api/gateway/wake", api_base.trim_end_matches('/'));
    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .no_proxy()
        .build()
    {
        Ok(c) => c,
        Err(_) => return false,
    };
    let mut req = client.post(url).json(&serde_json::json!({}));
    if let Some(native) = native_gateway.as_ref() {
        match native
            .mint_ticket(
                crate::process::gateway_control::GatewayTicketPurpose::NativeHttp,
                None,
                std::time::Duration::from_secs(3),
            )
            .await
        {
            Ok(ticket) => {
                req = req.header("X-Hermes-Gateway-Ticket", ticket);
            }
            Err(err) => {
                log::debug!("Core /api/gateway/wake ticket mint failed: {err}");
                return false;
            }
        }
    } else if let Some(token) = token.as_deref().filter(|t| !t.is_empty()) {
        req = req
            .header("Authorization", format!("Bearer {token}"))
            .header("X-Hermes-Session-Token", token);
    }
    match req.send().await {
        Ok(resp) if resp.status().is_success() => {
            log::info!("Core /api/gateway/wake acknowledged");
            true
        }
        Ok(resp) if resp.status().as_u16() == 404 => {
            log::debug!("Core /api/gateway/wake not supported (404), skipping");
            false
        }
        Ok(resp) => {
            log::debug!("Core /api/gateway/wake returned HTTP {}", resp.status());
            false
        }
        Err(err) => {
            log::debug!("Core /api/gateway/wake request skipped: {err}");
            false
        }
    }
}

/// Human-friendly Chinese label for IM platform identifiers.
pub fn platform_display_name(id: &str) -> &'static str {
    match id.to_ascii_lowercase().as_str() {
        "feishu" | "lark" => "飞书",
        "weixin" | "wechat" => "微信",
        "wecom" | "wework" => "企微",
        "dingtalk" => "钉钉",
        "qq" | "qqbot" => "QQ",
        "telegram" => "Telegram",
        "slack" => "Slack",
        "discord" => "Discord",
        _ => "IM",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use tempfile::TempDir;

    #[test]
    fn background_settings_defaults_and_roundtrip() {
        let dir = TempDir::new().unwrap();
        let home = dir.path().to_str().unwrap();

        let defaults = read_settings(home);
        assert_eq!(defaults, BackgroundSettings::default());
        assert_eq!(defaults.close_behavior, CloseWindowBehavior::KeepBackground);
        assert!(defaults.prevent_app_nap);
        assert!(defaults.prevent_sleep_during_work);
        assert!(!defaults.prevent_sleep_on_ac_gateway);
        assert!(defaults.wake_reconnect_enabled);
        assert!(defaults.confirm_before_quit);

        let updated = save_settings_patch(
            home,
            BackgroundSettingsPatch {
                close_behavior: Some(CloseWindowBehavior::HideOnly),
                prevent_app_nap: Some(false),
                prevent_sleep_during_work: Some(true),
                prevent_sleep_on_ac_gateway: Some(true),
                wake_reconnect_enabled: Some(false),
                confirm_before_quit: Some(false),
            },
        )
        .unwrap();

        assert_eq!(updated.close_behavior, CloseWindowBehavior::HideOnly);
        assert!(!updated.prevent_app_nap);
        assert!(updated.prevent_sleep_during_work);
        assert!(updated.prevent_sleep_on_ac_gateway);
        assert!(!updated.wake_reconnect_enabled);
        assert!(!updated.confirm_before_quit);
        assert_eq!(read_settings(home), updated);
    }

    #[test]
    fn one_shot_hint_triggers_exactly_once() {
        let dir = TempDir::new().unwrap();
        let home = dir.path().to_str().unwrap();
        assert!(claim_one_shot_hint(home, KV_CLOSE_TO_TRAY_HINT_SHOWN));
        assert!(!claim_one_shot_hint(home, KV_CLOSE_TO_TRAY_HINT_SHOWN));
        assert!(claim_one_shot_hint(home, KV_CMD_Q_HINT_SHOWN));
        assert!(!claim_one_shot_hint(home, KV_CMD_Q_HINT_SHOWN));
    }

    #[test]
    fn quit_confirmation_gate_checks_preference_and_live_work() {
        assert!(should_confirm_quit(true, 1, 0, false));
        assert!(should_confirm_quit(true, 0, 2, false));
        assert!(should_confirm_quit(true, 0, 0, true));
        assert!(!should_confirm_quit(true, 0, 0, false));
        assert!(!should_confirm_quit(false, 2, 3, true));
    }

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
    #[serial_test::serial]
    fn explicit_quit_flag_toggles_cleanly() {
        reset_explicit_quit_for_tests();
        assert!(!is_explicit_quit_requested());
        mark_explicit_quit_requested();
        assert!(is_explicit_quit_requested());
        reset_explicit_quit_for_tests();
        assert!(!is_explicit_quit_requested());
    }
}
