//! Background daemon settings, live status snapshot, and quit coordination.
//!
//! Centralizes the desktop app's always-on background lifecycle:
//! - Persisted preferences in `ui_store` KV (close-to-tray behavior, power
//!   sleep-guard toggles, wake reconnect toggle, quit confirmation toggle, and
//!   one-shot hint flags).
//! - Shared live telemetry populated by `gateway_telemetry` (reusing its existing
//!   10s `/api/status` poll with zero extra HTTP polling).
//! - Explicit quit coordination so window close (`×`/`⌘W`) and macOS `⌘Q`
//!   keep the background daemon alive by default while tray "停止后台服务并完全退出"
//!   (and NSIS `quit-request.json` / OS `WM_ENDSESSION`) perform a clean full exit.

use crate::gateway_telemetry::live_telemetry;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};

use crate::error::AppResult;
use crate::prevent_sleep::SleepPolicy;
use crate::state::AppState;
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
    pub(crate) fn hide_on_window_close(self, tray_available: bool) -> bool {
        tray_available && matches!(self, Self::KeepBackground | Self::HideOnly)
    }

    #[cfg(any(target_os = "macos", test))]
    pub(crate) fn hide_on_cmd_q(self, tray_available: bool) -> bool {
        tray_available && self == Self::KeepBackground
    }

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

/// Only a committed full quit (including NSIS) stops the managed gateway.
/// Keep the event loop running for WebKit's exit flush and pending IPC.
pub fn request_unconditional_quit(app: &AppHandle) {
    // Close the confirmation and spawn gates before the async task is polled.
    crate::process::process_util::mark_app_exiting();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        finish_full_quit(&app.state::<AppState>(), || app.exit(0)).await;
    });
}

pub(crate) async fn drain_before_exit(state: &AppState) {
    state
        .full_quit
        .get_or_init(|| async {
            crate::process::process_util::mark_app_exiting();
            // NSIS allows 6s before WM_CLOSE and another 3.5s before Kill.
            // Leave room for its file watcher and the final UI cleanup.
            let stop = crate::commands::restart::stop_for_full_quit(state);
            match tokio::time::timeout(std::time::Duration::from_secs(8), stop).await {
                Ok(Ok(())) => {}
                Ok(Err(error)) => log::warn!("Could not confirm managed gateway shutdown: {error}"),
                Err(_) => log::warn!("Timed out stopping managed gateway on full quit"),
            }
        })
        .await;
}

pub(crate) async fn finish_full_quit(state: &AppState, exit: impl FnOnce()) {
    drain_before_exit(state).await;
    if !EXPLICIT_QUIT_REQUESTED.swap(true, Ordering::SeqCst) {
        exit();
    }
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
    if crate::process::process_util::app_exiting() {
        return;
    }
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
        || crate::gateway_telemetry::phase() == crate::gateway_telemetry::Phase::Running;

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
        Ok(inner)
            if matches!(
                inner.dashboard_auth(),
                crate::state::DashboardAuth::Unavailable
            ) =>
        {
            return false
        }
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
        .redirect(reqwest::redirect::Policy::none())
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
    match crate::gateway_telemetry::platform_id(id)
        .to_ascii_lowercase()
        .as_str()
    {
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
    fn close_and_cmd_q_only_hide_when_the_tray_can_restore_the_window() {
        use CloseWindowBehavior::*;
        for (behavior, close, cmd_q) in [
            (KeepBackground, true, true),
            (HideOnly, true, false),
            (QuitAll, false, false),
        ] {
            assert_eq!(behavior.hide_on_window_close(true), close);
            assert_eq!(behavior.hide_on_cmd_q(true), cmd_q);
            assert!(!behavior.hide_on_window_close(false));
            assert!(!behavior.hide_on_cmd_q(false));
        }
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
