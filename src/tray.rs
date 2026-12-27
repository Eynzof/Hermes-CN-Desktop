//! System tray integration for the desktop app.
//!
//! Closing the main window keeps the managed runtime alive by default. The tray
//! provides live status visibility, quick navigation, gateway restart, autostart
//! sync, and the explicit "停止后台服务并完全退出" action.
//!
//! **In-place differential refresh**: after `install()`, menu item handles
//! (`MenuItem` / `CheckMenuItem`) are updated in place via `.set_text()` /
//! `.set_enabled()` / `.set_checked()`. We never call `tray.set_menu(...)`
//! again, which prevents menu flicker / dismissal while open.

use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(target_os = "windows")]
use std::sync::Arc;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::menu::{CheckMenuItem, MenuBuilder, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Emitter, Manager, Runtime, WebviewWindow, Window, Wry};

use crate::autostart::AutostartStatus;
use crate::background::{self, platform_display_name};
use crate::connection::ConnectionMode;
use crate::gateway_watchdog::Phase;
use crate::state::AppState;

pub const MAIN_WINDOW_LABEL: &str = "main";

/// 主窗口从托盘重新显示出来时发给页面（F-19）。窗口收在托盘里时，Windows 上的
/// WebView2 页面处理不到网关帧；页面收到这个事件就核对一次进行中的回合，
/// 把收起期间结束的回复补出来。载荷见 [`MainWindowShown`]。
pub const MAIN_WINDOW_SHOWN_EVENT: &str = "main-window-shown";

/// 托盘菜单点击快捷页面时发给前端的路由事件，载荷为 `{ path: "/..." }`。
pub const TRAY_NAVIGATE_EVENT: &str = "tray-navigate";

const TRAY_ID: &str = "hermes-main-tray";
const MENU_STATUS_HEADER: &str = "hermes-tray-status";
const MENU_OPEN_MAIN: &str = "hermes-tray-open-main";
const MENU_NEW_CHAT: &str = "hermes-tray-new-chat";
const MENU_BACKGROUND: &str = "hermes-tray-background";
const MENU_RESTART_GATEWAY: &str = "hermes-tray-restart-gateway";
const MENU_HEALTH: &str = "hermes-tray-health";
const MENU_CHECK_UPDATES: &str = "hermes-tray-check-updates";
const MENU_AUTOSTART: &str = "hermes-tray-autostart";
const MENU_PREFERENCES: &str = "hermes-tray-preferences";
const MENU_QUIT: &str = "hermes-tray-quit";

/// Windows `NOTIFYICONDATAW.szTip` holds 128 UTF-16 code units including NUL.
const WINDOWS_TOOLTIP_MAX_UTF16: usize = 127;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TrayMenuAction {
    OpenMainWindow,
    NewChat,
    OpenBackground,
    RestartGateway,
    OpenHealth,
    OpenUpdates,
    ToggleAutostart,
    OpenPreferences,
    Quit,
}

fn action_for_menu_id(id: &str) -> Option<TrayMenuAction> {
    match id {
        MENU_OPEN_MAIN => Some(TrayMenuAction::OpenMainWindow),
        MENU_NEW_CHAT => Some(TrayMenuAction::NewChat),
        MENU_BACKGROUND => Some(TrayMenuAction::OpenBackground),
        MENU_RESTART_GATEWAY => Some(TrayMenuAction::RestartGateway),
        MENU_HEALTH => Some(TrayMenuAction::OpenHealth),
        MENU_CHECK_UPDATES => Some(TrayMenuAction::OpenUpdates),
        MENU_AUTOSTART => Some(TrayMenuAction::ToggleAutostart),
        MENU_PREFERENCES => Some(TrayMenuAction::OpenPreferences),
        MENU_QUIT => Some(TrayMenuAction::Quit),
        _ => None,
    }
}

fn click_should_open_main(button: MouseButton, button_state: Option<MouseButtonState>) -> bool {
    button == MouseButton::Left
        && button_state
            .map(|state| state == MouseButtonState::Up)
            .unwrap_or(true)
}

fn tray_event_should_open_main(event: &TrayIconEvent) -> bool {
    // On macOS, left-click directly opens the status menu (`show_menu_on_left_click(true)`),
    // while Dock click raises the window via `RunEvent::Reopen`.
    if cfg!(target_os = "macos") {
        return false;
    }
    match event {
        TrayIconEvent::Click {
            button,
            button_state,
            ..
        } => click_should_open_main(*button, Some(*button_state)),
        TrayIconEvent::DoubleClick { button, .. } => click_should_open_main(*button, None),
        _ => false,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrayViewModel {
    pub status_line: String,
    pub tooltip: String,
    pub gateway_action_label: String,
    pub gateway_action_enabled: bool,
    pub updates_label: String,
}

#[derive(Debug, Clone)]
pub struct TrayStatusInputs {
    pub managed: bool,
    pub dashboard_ready: bool,
    pub supervisor_paused: bool,
    pub gateway_running: bool,
    pub gateway_restarting: bool,
    pub watchdog_phase: Phase,
    pub connected_platforms: Vec<String>,
    pub active_tasks: usize,
    pub update_available_version: Option<String>,
}

/// Pure renderer for the dynamic tray status header, tooltip, gateway action
/// label/enabled state, and updates label.
pub fn build_tray_view_model(input: &TrayStatusInputs) -> TrayViewModel {
    let mut parts: Vec<String> = Vec::new();
    let head = if input.supervisor_paused {
        "⚠ 内核自动重启已暂停"
    } else if !input.dashboard_ready {
        "○ 后台服务启动中…"
    } else if input.gateway_restarting || input.watchdog_phase == Phase::Starting {
        "◐ 网关启动中…"
    } else if input.watchdog_phase == Phase::Paused {
        "⚠ 网关重连已暂停"
    } else if input.gateway_running || input.watchdog_phase == Phase::Running {
        "● 网关运行中"
    } else if !input.managed {
        "● 已连接外部后端"
    } else {
        "● 后台守护运行中"
    };
    parts.push(head.to_string());

    if !input.connected_platforms.is_empty() {
        let mut names: Vec<&'static str> = input
            .connected_platforms
            .iter()
            .map(|id| platform_display_name(id))
            .collect();
        names.dedup();
        parts.push(names.join("/"));
    }

    if input.active_tasks > 0 {
        parts.push(format!("{} 个任务进行中", input.active_tasks));
    }

    let status_line = parts.join(" · ");
    let tooltip = truncate_tooltip(
        &format!("Hermes · {status_line}"),
        WINDOWS_TOOLTIP_MAX_UTF16,
    );

    let (gateway_action_label, gateway_action_enabled) = if !input.managed {
        ("重启网关（仅托管模式）".to_string(), false)
    } else if input.gateway_restarting {
        ("网关重启中…".to_string(), false)
    } else if !input.dashboard_ready {
        ("重启网关".to_string(), false)
    } else if input.gateway_running || input.watchdog_phase == Phase::Running {
        ("重启网关".to_string(), true)
    } else {
        ("启动网关".to_string(), true)
    };

    let updates_label = match input.update_available_version.as_deref() {
        Some(ver) if !ver.trim().is_empty() => {
            let clean = ver.trim().trim_start_matches('v');
            format!("发现新版本 v{clean}…")
        }
        _ => "检查更新".to_string(),
    };

    TrayViewModel {
        status_line,
        tooltip,
        gateway_action_label,
        gateway_action_enabled,
        updates_label,
    }
}

/// Truncate a tray tooltip to at most `max_utf16_units` UTF-16 code units
/// (Windows `NOTIFYICONDATAW.szTip` limit is 128 WCHARs including NUL = 127),
/// respecting Unicode scalar boundaries and appending `…` when truncated.
pub fn truncate_tooltip(text: &str, max_utf16_units: usize) -> String {
    if text.encode_utf16().count() <= max_utf16_units {
        return text.to_string();
    }
    if max_utf16_units == 0 {
        return String::new();
    }
    let ellipsis = '…';
    let ellipsis_units = ellipsis.len_utf16();
    let budget = max_utf16_units.saturating_sub(ellipsis_units);
    let mut used = 0usize;
    let mut out = String::new();
    for ch in text.chars() {
        let len = ch.len_utf16();
        if used + len > budget {
            break;
        }
        out.push(ch);
        used += len;
    }
    out.push(ellipsis);
    out
}

struct TrayMenuHandles {
    status_item: MenuItem<Wry>,
    restart_gateway_item: MenuItem<Wry>,
    check_updates_item: MenuItem<Wry>,
    autostart_item: CheckMenuItem<Wry>,
    last_view: Option<TrayViewModel>,
    last_autostart: Option<(bool, bool)>,
}

static TRAY_INSTALLED: AtomicBool = AtomicBool::new(false);
static TRAY_HANDLES: OnceLock<Mutex<TrayMenuHandles>> = OnceLock::new();
static PENDING_TRAY_ROUTE: Mutex<Option<String>> = Mutex::new(None);
static WEB_CONTENT_TERMINATED: AtomicBool = AtomicBool::new(false);

pub fn is_installed() -> bool {
    TRAY_INSTALLED.load(Ordering::Relaxed)
}

pub fn mark_web_content_terminated() {
    WEB_CONTENT_TERMINATED.store(true, Ordering::SeqCst);
}

pub fn take_web_content_terminated() -> bool {
    WEB_CONTENT_TERMINATED.swap(false, Ordering::SeqCst)
}

pub fn take_pending_tray_route() -> Option<String> {
    PENDING_TRAY_ROUTE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .take()
}

fn record_pending_tray_route(path: &str) {
    let mut slot = PENDING_TRAY_ROUTE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    *slot = Some(path.to_string());
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TrayNavigatePayload {
    path: String,
}

/// Raise the main window and ask the frontend router to navigate to `path`.
/// Also caches `path` in `PENDING_TRAY_ROUTE` so cold-start (`--autostart`)
/// mounts pick it up reliably even if React had not subscribed yet.
pub fn navigate_from_tray(app: &AppHandle, path: &str) {
    record_pending_tray_route(path);
    show_main_window(app);
    if let Err(err) = app.emit(
        TRAY_NAVIGATE_EVENT,
        TrayNavigatePayload {
            path: path.to_string(),
        },
    ) {
        log::debug!("Failed to emit {TRAY_NAVIGATE_EVENT} ({path}): {err}");
    }
}

fn trigger_tray_gateway_restart(app: AppHandle) {
    let (managed, is_unified_gateway, api_base, token, hermes_home) =
        match app.state::<AppState>().inner.lock() {
            Ok(inner) => (
                inner.connection_mode == ConnectionMode::Managed,
                inner
                    .dashboard_handle
                    .as_ref()
                    .is_some_and(|handle| handle.managed_gateway.is_some()),
                inner.api_base_url.clone(),
                inner.session_token.clone(),
                inner.hermes_home.clone(),
            ),
            Err(_) => return,
        };
    if !managed || api_base.trim().is_empty() {
        return;
    }

    background::set_gateway_restarting(&app, true);
    tauri::async_runtime::spawn(async move {
        if is_unified_gateway {
            // Probe live Gateway `/api/status` plus local WS relay & activity
            // registry before restarting from tray; if active work is running
            // (native, browser Webapp, or IM), open `/background` so the user
            // explicitly confirms instead of silently cutting off replies (#11).
            let state = app.state::<AppState>();
            let (live_agents, probe_unknown) =
                match crate::commands::background::probe_live_active_agents(&state).await {
                    crate::commands::background::LiveActivityProbe::Known(n) => (n, false),
                    crate::commands::background::LiveActivityProbe::Unknown => (0, true),
                };
            let active_work = background::current_active_task_count().max(live_agents);
            if probe_unknown || active_work > 0 {
                background::set_gateway_restarting(&app, false);
                sync_menu_from_runtime(&app);
                navigate_from_tray(&app, "/background");
                return;
            }
            if let Err(err) = crate::commands::runtime_manager::restart_dashboard(&state).await {
                log::warn!("Tray unified managed gateway restart failed: {err}");
            } else {
                crate::supervisor::resume_after_manual_restart();
                let _ = app.emit("managed-runtime-changed", ());
            }
            background::set_gateway_restarting(&app, false);
            sync_menu_from_runtime(&app);
            return;
        }
        let root = crate::gateway_watchdog::gateway_home();
        if crate::gateway_watchdog::is_named_profile_home(&hermes_home, &root) {
            let home = hermes_home.clone();
            let res = tokio::task::spawn_blocking(move || {
                crate::gateway_watchdog::start_for_named_profile(&home)
            })
            .await;
            if let Ok(Err(err)) = res {
                log::warn!("Tray gateway start for named profile failed: {err}");
            }
        } else {
            let url = format!("{}/api/gateway/restart", api_base.trim_end_matches('/'));
            if let Ok(client) = reqwest::Client::builder()
                .timeout(Duration::from_secs(15))
                .no_proxy()
                .build()
            {
                let mut req = client.post(url).json(&serde_json::json!({}));
                if let Some(tok) = token.as_deref().filter(|t| !t.is_empty()) {
                    req = req
                        .header("Authorization", format!("Bearer {tok}"))
                        .header("X-Hermes-Session-Token", tok);
                }
                if let Err(err) = req.send().await {
                    log::warn!("Tray gateway restart request failed: {err}");
                }
            }
        }
        crate::gateway_watchdog::trigger_wake("tray_restart");
        tokio::time::sleep(Duration::from_secs(2)).await;
        background::set_gateway_restarting(&app, false);
    });
}

fn toggle_autostart_from_tray(app: AppHandle) {
    tauri::async_runtime::spawn_blocking(move || {
        let current = crate::autostart::status();
        if current.unavailable.is_some() {
            sync_autostart_item(&app, &current);
            return;
        }
        match crate::autostart::set_enabled(!current.enabled) {
            Ok(updated) => {
                sync_autostart_item(&app, &updated);
                let _ = app.emit(background::AUTOSTART_CHANGED_EVENT, &updated);
            }
            Err(err) => {
                log::warn!("Failed to toggle autostart from tray: {err}");
                let latest = crate::autostart::status();
                sync_autostart_item(&app, &latest);
            }
        }
    });
}

pub fn install(app: &App) -> tauri::Result<()> {
    let initial_autostart = crate::autostart::status();

    let status_item = MenuItem::with_id(
        app,
        MENU_STATUS_HEADER,
        "○ 后台服务初始化中…",
        false,
        None::<&str>,
    )?;
    let open_main = MenuItem::with_id(app, MENU_OPEN_MAIN, "打开主窗口", true, None::<&str>)?;
    let new_chat = MenuItem::with_id(app, MENU_NEW_CHAT, "新建对话", true, None::<&str>)?;
    let background_item =
        MenuItem::with_id(app, MENU_BACKGROUND, "后台服务与任务…", true, None::<&str>)?;

    let restart_gateway_item =
        MenuItem::with_id(app, MENU_RESTART_GATEWAY, "重启网关", false, None::<&str>)?;
    let health_item = MenuItem::with_id(app, MENU_HEALTH, "健康检查", true, None::<&str>)?;
    let check_updates_item =
        MenuItem::with_id(app, MENU_CHECK_UPDATES, "检查更新", true, None::<&str>)?;

    let autostart_item = CheckMenuItem::with_id(
        app,
        MENU_AUTOSTART,
        "开机静默自启",
        initial_autostart.unavailable.is_none(),
        initial_autostart.enabled,
        None::<&str>,
    )?;
    let preferences_item =
        MenuItem::with_id(app, MENU_PREFERENCES, "偏好设置…", true, None::<&str>)?;

    let quit_item =
        MenuItem::with_id(app, MENU_QUIT, "停止后台服务并完全退出", true, None::<&str>)?;

    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let sep3 = PredefinedMenuItem::separator(app)?;
    let sep4 = PredefinedMenuItem::separator(app)?;

    let menu = MenuBuilder::new(app)
        .item(&status_item)
        .item(&sep1)
        .item(&open_main)
        .item(&new_chat)
        .item(&background_item)
        .item(&sep2)
        .item(&restart_gateway_item)
        .item(&health_item)
        .item(&check_updates_item)
        .item(&sep3)
        .item(&autostart_item)
        .item(&preferences_item)
        .item(&sep4)
        .item(&quit_item)
        .build()?;

    let show_menu_on_left_click = cfg!(target_os = "macos");

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("Hermes · 后台服务初始化中…")
        .show_menu_on_left_click(show_menu_on_left_click)
        .on_menu_event(|app, event| match action_for_menu_id(event.id().as_ref()) {
            Some(TrayMenuAction::OpenMainWindow) => show_main_window(app),
            Some(TrayMenuAction::NewChat) => navigate_from_tray(app, "/"),
            Some(TrayMenuAction::OpenBackground) => navigate_from_tray(app, "/background"),
            Some(TrayMenuAction::RestartGateway) => trigger_tray_gateway_restart(app.clone()),
            Some(TrayMenuAction::OpenHealth) => navigate_from_tray(app, "/health"),
            Some(TrayMenuAction::OpenUpdates) => navigate_from_tray(app, "/updates"),
            Some(TrayMenuAction::ToggleAutostart) => toggle_autostart_from_tray(app.clone()),
            Some(TrayMenuAction::OpenPreferences) => navigate_from_tray(app, "/common"),
            Some(TrayMenuAction::Quit) => background::request_explicit_quit(app),
            None => {}
        })
        .on_tray_icon_event(|tray, event| {
            if tray_event_should_open_main(&event) {
                show_main_window(tray.app_handle());
            }
        });

    #[cfg(target_os = "windows")]
    let initial_windows_theme = current_windows_taskbar_theme();

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .icon(macos_tray_template_icon())
            .icon_as_template(true);
    }

    #[cfg(target_os = "windows")]
    {
        builder = builder.icon(windows_tray_icon_for_theme(initial_windows_theme));
    }

    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        builder = builder.icon(linux_tray_icon());
    }

    builder.build(app)?;

    let _ = TRAY_HANDLES.set(Mutex::new(TrayMenuHandles {
        status_item,
        restart_gateway_item,
        check_updates_item,
        autostart_item,
        last_view: None,
        last_autostart: Some((
            initial_autostart.enabled,
            initial_autostart.unavailable.is_none(),
        )),
    }));
    TRAY_INSTALLED.store(true, Ordering::Relaxed);

    #[cfg(target_os = "windows")]
    install_windows_taskbar_theme_sync(app, initial_windows_theme);

    Ok(())
}

/// Update the tray's `CheckMenuItem` for autostart in place (zero menu rebuild).
pub fn sync_autostart_item(app: &AppHandle, status: &AutostartStatus) {
    let enabled = status.enabled;
    let available = status.unavailable.is_none();
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(lock) = TRAY_HANDLES.get() else {
            return;
        };
        let mut guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard.last_autostart == Some((enabled, available)) {
            return;
        }
        let _ = guard.autostart_item.set_checked(enabled);
        let _ = guard.autostart_item.set_enabled(available);
        guard.last_autostart = Some((enabled, available));
        let _ = handle;
    });
}

/// Differentially refresh the dynamic tray status header, tooltip, gateway
/// action item, and updates item in place from current runtime & watchdog state.
pub fn sync_menu_from_runtime(app: &AppHandle) {
    if !is_installed() {
        return;
    }
    let (managed, dashboard_ready) = match app.state::<AppState>().inner.lock() {
        Ok(inner) => (
            inner.connection_mode == ConnectionMode::Managed,
            inner.dashboard_handle.is_some() && !inner.api_base_url.trim().is_empty(),
        ),
        Err(_) => return,
    };
    let live = background::live_telemetry();
    let inputs = TrayStatusInputs {
        managed,
        dashboard_ready,
        supervisor_paused: crate::supervisor::is_paused(),
        gateway_running: live.gateway_running,
        gateway_restarting: live.gateway_restarting,
        watchdog_phase: crate::gateway_watchdog::phase(),
        connected_platforms: live.connected_platform_ids(),
        active_tasks: background::current_active_task_count(),
        update_available_version: live.update_available_version,
    };
    let next_view = build_tray_view_model(&inputs);
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(lock) = TRAY_HANDLES.get() else {
            return;
        };
        let mut guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let prev = guard.last_view.as_ref();
        if prev.is_none_or(|p| p.status_line != next_view.status_line) {
            let _ = guard.status_item.set_text(&next_view.status_line);
        }
        if prev.is_none_or(|p| p.gateway_action_label != next_view.gateway_action_label) {
            let _ = guard
                .restart_gateway_item
                .set_text(&next_view.gateway_action_label);
        }
        if prev.is_none_or(|p| p.gateway_action_enabled != next_view.gateway_action_enabled) {
            let _ = guard
                .restart_gateway_item
                .set_enabled(next_view.gateway_action_enabled);
        }
        if prev.is_none_or(|p| p.updates_label != next_view.updates_label) {
            let _ = guard.check_updates_item.set_text(&next_view.updates_label);
        }
        if prev.is_none_or(|p| p.tooltip != next_view.tooltip) {
            if let Some(tray) = app_handle.tray_by_id(TRAY_ID) {
                let _ = tray.set_tooltip(Some(&next_view.tooltip));
            }
        }
        guard.last_view = Some(next_view);
    });
}

/// macOS 菜单栏专用单色透明模板图标（44×44 `@2x`，官网透视双棱精炼版金字塔）。
/// 配合 `.icon_as_template(true)` 由 macOS 原生按浅/深状态栏与壁纸自动反色，
/// 彻底去掉底框并与系统 Wi-Fi / 电池图标保持齐平体量。
#[cfg(any(target_os = "macos", test))]
fn macos_tray_template_icon() -> tauri::image::Image<'static> {
    tauri::include_image!("icons/tray-macos-template.png")
}

/// Windows 系统任务栏主题（对应注册表 `SystemUsesLightTheme`）。
#[cfg(any(target_os = "windows", test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WindowsTaskbarTheme {
    Light,
    Dark,
}

/// 将 Windows 注册表 `HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize`
/// 下的 `SystemUsesLightTheme` (`REG_DWORD`) 映射为任务栏主题：
/// - `Some(1)` → 浅色任务栏（使用深石墨 `#111111` 透明金字塔）
/// - `Some(0)` 或读取失败 → 默认深色任务栏（使用纯白 `#FFFFFF` 透明金字塔）
#[cfg(any(target_os = "windows", test))]
fn windows_taskbar_theme_from_registry_value(raw_value: Option<u32>) -> WindowsTaskbarTheme {
    match raw_value {
        Some(1) => WindowsTaskbarTheme::Light,
        _ => WindowsTaskbarTheme::Dark,
    }
}

/// Windows 浅色任务栏专用深色透明单色金字塔图标（32×32，`#111111`）。
#[cfg(any(target_os = "windows", test))]
fn windows_light_taskbar_tray_icon() -> tauri::image::Image<'static> {
    tauri::include_image!("icons/tray-windows-light-taskbar.png")
}

/// Windows 深色任务栏专用纯白透明单色金字塔图标（32×32，`#FFFFFF`）。
#[cfg(any(target_os = "windows", test))]
fn windows_dark_taskbar_tray_icon() -> tauri::image::Image<'static> {
    tauri::include_image!("icons/tray-windows-dark-taskbar.png")
}

#[cfg(any(target_os = "windows", test))]
fn windows_tray_icon_for_theme(theme: WindowsTaskbarTheme) -> tauri::image::Image<'static> {
    match theme {
        WindowsTaskbarTheme::Light => windows_light_taskbar_tray_icon(),
        WindowsTaskbarTheme::Dark => windows_dark_taskbar_tray_icon(),
    }
}

/// Linux 系统托盘专用高对比透明金字塔图标（32×32，适配主流深色面板）。
#[cfg(any(all(not(target_os = "macos"), not(target_os = "windows")), test))]
fn linux_tray_icon() -> tauri::image::Image<'static> {
    tauri::include_image!("icons/tray-windows-dark-taskbar.png")
}

#[cfg(target_os = "windows")]
const WINDOWS_PERSONALIZE_SUBKEY: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";

#[cfg(target_os = "windows")]
const WINDOWS_SYSTEM_USES_LIGHT_THEME_VALUE: &str = "SystemUsesLightTheme";

#[cfg(target_os = "windows")]
fn read_windows_system_uses_light_theme() -> Option<u32> {
    use winreg::enums::HKEY_CURRENT_USER;

    winreg::RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(WINDOWS_PERSONALIZE_SUBKEY)
        .ok()?
        .get_value::<u32, _>(WINDOWS_SYSTEM_USES_LIGHT_THEME_VALUE)
        .ok()
}

#[cfg(target_os = "windows")]
fn current_windows_taskbar_theme() -> WindowsTaskbarTheme {
    windows_taskbar_theme_from_registry_value(read_windows_system_uses_light_theme())
}

#[cfg(target_os = "windows")]
fn refresh_windows_tray_icon<R: Runtime>(
    app: &AppHandle<R>,
    last_theme: &Mutex<WindowsTaskbarTheme>,
) {
    let mut current = last_theme
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let next_theme = current_windows_taskbar_theme();
    if *current == next_theme {
        return;
    }
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        log::debug!("System tray handle unavailable during Windows taskbar theme refresh");
        return;
    };
    match tray.set_icon(Some(windows_tray_icon_for_theme(next_theme))) {
        Ok(()) => {
            *current = next_theme;
            log::info!(
                "Updated Windows system tray icon for {:?} taskbar",
                next_theme
            );
        }
        Err(err) => {
            log::warn!(
                "Failed to update Windows system tray icon for {:?} taskbar: {}",
                next_theme,
                err
            );
        }
    }
}

#[cfg(target_os = "windows")]
struct OwnedRegKey(windows_sys::Win32::System::Registry::HKEY);

#[cfg(target_os = "windows")]
impl Drop for OwnedRegKey {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: `self.0` was opened by `RegOpenKeyExW` and is uniquely owned here.
            unsafe {
                windows_sys::Win32::System::Registry::RegCloseKey(self.0);
            }
        }
    }
}

/// 安装 Windows 任务栏浅/深主题动态同步：
/// 1. 监听主窗口 `ThemeChanged` 事件并在后台线程触发刷新（避免在主线程事件回调内重入阻塞）；
/// 2. 在轻量内核阻塞线程中通过 `RegNotifyChangeKeyValue` 监听 `Personalize` 注册表键变更，
///    零轮询、零后台 CPU 占用，同时覆盖「Windows 自定义模式下仅切换任务栏颜色」场景。
#[cfg(target_os = "windows")]
fn install_windows_taskbar_theme_sync(app: &App, initial_theme: WindowsTaskbarTheme) {
    let last_theme = Arc::new(Mutex::new(initial_theme));

    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let app_handle = app.handle().clone();
        let shared_theme = Arc::clone(&last_theme);
        window.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::ThemeChanged(_)) {
                let app_handle = app_handle.clone();
                let shared_theme = Arc::clone(&shared_theme);
                tauri::async_runtime::spawn_blocking(move || {
                    refresh_windows_tray_icon(&app_handle, &shared_theme);
                });
            }
        });
    }

    let app_handle = app.handle().clone();
    let watcher_theme = Arc::clone(&last_theme);
    let spawn_result = std::thread::Builder::new()
        .name("windows-tray-theme-watch".into())
        .spawn(move || {
            watch_windows_taskbar_theme_registry(app_handle, watcher_theme);
        });
    if let Err(err) = spawn_result {
        log::warn!(
            "Failed to spawn Windows taskbar theme watcher thread: {}",
            err
        );
    }
}

#[cfg(target_os = "windows")]
fn watch_windows_taskbar_theme_registry(
    app_handle: AppHandle,
    last_theme: Arc<Mutex<WindowsTaskbarTheme>>,
) {
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{
        RegNotifyChangeKeyValue, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_NOTIFY, KEY_READ,
        REG_NOTIFY_CHANGE_LAST_SET,
    };

    let subkey_wide: Vec<u16> = WINDOWS_PERSONALIZE_SUBKEY
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let mut raw_key: HKEY = std::ptr::null_mut();
    // SAFETY: `subkey_wide` is NUL-terminated UTF-16 and `raw_key` is a valid out-pointer.
    let open_status = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            subkey_wide.as_ptr(),
            0,
            KEY_READ | KEY_NOTIFY,
            &mut raw_key,
        )
    };
    if open_status != ERROR_SUCCESS || raw_key.is_null() {
        log::debug!(
            "Unable to watch Windows Personalize registry key (win32 error {})",
            open_status
        );
        return;
    }
    let key = OwnedRegKey(raw_key);

    // 防止启动首次读取与注册表监听建立之间的瞬时切换漏掉。
    refresh_windows_tray_icon(&app_handle, &last_theme);

    loop {
        // 同步内核阻塞等待：注册表值未变化时不消耗任何 CPU。
        // SAFETY: `key.0` is an open registry key handle with `KEY_NOTIFY` access.
        let wait_status = unsafe {
            RegNotifyChangeKeyValue(
                key.0,
                0,
                REG_NOTIFY_CHANGE_LAST_SET,
                std::ptr::null_mut(),
                0,
            )
        };
        if wait_status != ERROR_SUCCESS {
            log::debug!(
                "Stopping Windows taskbar theme registry watch (win32 error {})",
                wait_status
            );
            break;
        }
        refresh_windows_tray_icon(&app_handle, &last_theme);
    }
}

/// 主窗口什么时候收进托盘的；没收起时是 None。
#[derive(Debug, Default)]
struct HiddenToTray {
    since: Option<Instant>,
}

impl HiddenToTray {
    fn hide(&mut self, now: Instant) {
        // 已经收着时再收一次（重复的关闭请求）不重置时间。
        self.since.get_or_insert(now);
    }

    /// 窗口重新显示：返回收起了多久，并清掉记录。
    fn show(&mut self, now: Instant) -> Option<Duration> {
        self.since
            .take()
            .map(|since| now.saturating_duration_since(since))
    }
}

static HIDDEN_TO_TRAY: Mutex<HiddenToTray> = Mutex::new(HiddenToTray { since: None });

/// Explicitly mark the main window as hidden to tray (e.g., on `--autostart`
/// silent boot) so `main_window_hidden_to_tray()`, fallback notifications, and
/// first-open `main-window-shown` resync all work cleanly.
pub fn mark_hidden_to_tray() {
    if let Ok(mut state) = HIDDEN_TO_TRAY.lock() {
        state.hide(Instant::now());
    }
}

/// 主窗口现在是否收在托盘里（关闭按钮收起或开机静默启动，还没被重新显示）。
pub fn main_window_hidden_to_tray() -> bool {
    HIDDEN_TO_TRAY
        .lock()
        .map(|state| state.since.is_some())
        .unwrap_or(false)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MainWindowShown {
    pub hidden_for_ms: u64,
}

/// 主窗口重新显示出来了（托盘、点通知、再次启动，或别的途径让它拿到焦点）。
/// 之前收在托盘里时，告诉页面收起了多久。
pub fn note_main_window_shown<R: Runtime>(app: &AppHandle<R>) {
    let hidden_for = HIDDEN_TO_TRAY
        .lock()
        .ok()
        .and_then(|mut state| state.show(Instant::now()));
    let Some(hidden_for) = hidden_for else {
        return;
    };
    let payload = MainWindowShown {
        hidden_for_ms: u64::try_from(hidden_for.as_millis()).unwrap_or(u64::MAX),
    };
    if let Err(err) = app.emit(MAIN_WINDOW_SHOWN_EVENT, payload) {
        log::warn!("Failed to emit {}: {}", MAIN_WINDOW_SHOWN_EVENT, err);
    }
}

pub fn hide_main_window_to_tray<R: Runtime>(window: &Window<R>) {
    if let Err(err) = window.hide() {
        log::warn!("Failed to hide main window to tray: {}", err);
    } else {
        mark_hidden_to_tray();
        log::info!("Main window hidden to system tray");
    }
}

pub fn hide_webview_window_to_tray<R: Runtime>(window: &WebviewWindow<R>) {
    if let Err(err) = window.hide() {
        log::warn!("Failed to hide main webview window to tray: {}", err);
    } else {
        mark_hidden_to_tray();
        log::info!("Main window hidden to system tray");
    }
}

pub fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        log::warn!("Main window not found while restoring from tray");
        return;
    };

    if let Err(err) = window.unminimize() {
        log::debug!(
            "Failed to unminimize main window while restoring from tray: {}",
            err
        );
    }
    if let Err(err) = window.show() {
        log::warn!("Failed to show main window from tray: {}", err);
        return;
    }
    if let Err(err) = window.set_focus() {
        log::debug!("Failed to focus main window after tray restore: {}", err);
    }
    if take_web_content_terminated() {
        log::warn!(
            "Background WebContent process was terminated; reloading main window to self-heal"
        );
        if let Err(err) = window.reload() {
            log::warn!("Failed to reload main window after WebContent termination: {err}");
        }
    }
    note_main_window_shown(app);
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    fn count_center_visible_pixels(icon: &tauri::image::Image<'_>) -> usize {
        let w = icon.width() as usize;
        let h = icon.height() as usize;
        let rgba = icon.rgba();
        let mut count = 0usize;
        for y in (h / 4)..(3 * h / 4) {
            for x in (w / 4)..(3 * w / 4) {
                let offset = (y * w + x) * 4;
                if rgba[offset + 3] > 0 {
                    count += 1;
                }
            }
        }
        count
    }

    fn average_visible_luminance(icon: &tauri::image::Image<'_>) -> f64 {
        let mut weighted_sum = 0.0f64;
        let mut alpha_sum = 0.0f64;
        for px in icon.rgba().as_chunks::<4>().0 {
            if px[3] > 0 {
                let a = f64::from(px[3]);
                let lum = 0.2126 * f64::from(px[0])
                    + 0.7152 * f64::from(px[1])
                    + 0.0722 * f64::from(px[2]);
                weighted_sum += lum * a;
                alpha_sum += a;
            }
        }
        assert!(alpha_sum > 0.0, "icon must contain visible pixels");
        weighted_sum / alpha_sum
    }

    fn assert_transparent_outer_border(icon: &tauri::image::Image<'_>, label: &str) {
        let w = icon.width() as usize;
        let h = icon.height() as usize;
        let rgba = icon.rgba();
        for x in 0..w {
            for y in [0usize, h - 1] {
                let offset = (y * w + x) * 4;
                assert_eq!(
                    rgba[offset + 3],
                    0,
                    "{label}: border pixel ({x}, {y}) must be transparent"
                );
            }
        }
        for y in 0..h {
            for x in [0usize, w - 1] {
                let offset = (y * w + x) * 4;
                assert_eq!(
                    rgba[offset + 3],
                    0,
                    "{label}: border pixel ({x}, {y}) must be transparent"
                );
            }
        }
    }

    #[test]
    fn maps_known_tray_menu_ids() {
        assert_eq!(
            action_for_menu_id(MENU_OPEN_MAIN),
            Some(TrayMenuAction::OpenMainWindow)
        );
        assert_eq!(
            action_for_menu_id(MENU_NEW_CHAT),
            Some(TrayMenuAction::NewChat)
        );
        assert_eq!(
            action_for_menu_id(MENU_BACKGROUND),
            Some(TrayMenuAction::OpenBackground)
        );
        assert_eq!(
            action_for_menu_id(MENU_RESTART_GATEWAY),
            Some(TrayMenuAction::RestartGateway)
        );
        assert_eq!(
            action_for_menu_id(MENU_HEALTH),
            Some(TrayMenuAction::OpenHealth)
        );
        assert_eq!(
            action_for_menu_id(MENU_CHECK_UPDATES),
            Some(TrayMenuAction::OpenUpdates)
        );
        assert_eq!(
            action_for_menu_id(MENU_AUTOSTART),
            Some(TrayMenuAction::ToggleAutostart)
        );
        assert_eq!(
            action_for_menu_id(MENU_PREFERENCES),
            Some(TrayMenuAction::OpenPreferences)
        );
        assert_eq!(action_for_menu_id(MENU_QUIT), Some(TrayMenuAction::Quit));
        assert_eq!(action_for_menu_id(MENU_STATUS_HEADER), None);
        assert_eq!(action_for_menu_id("unrelated"), None);
    }

    #[test]
    fn tray_view_model_formats_dynamic_status_and_actions() {
        let running = build_tray_view_model(&TrayStatusInputs {
            managed: true,
            dashboard_ready: true,
            supervisor_paused: false,
            gateway_running: true,
            gateway_restarting: false,
            watchdog_phase: Phase::Running,
            connected_platforms: vec!["feishu".into(), "weixin".into()],
            active_tasks: 2,
            update_available_version: Some("1.1.0".into()),
        });
        assert_eq!(
            running.status_line,
            "● 网关运行中 · 飞书/微信 · 2 个任务进行中"
        );
        assert_eq!(running.gateway_action_label, "重启网关");
        assert!(running.gateway_action_enabled);
        assert_eq!(running.updates_label, "发现新版本 v1.1.0…");
        assert!(running.tooltip.encode_utf16().count() <= WINDOWS_TOOLTIP_MAX_UTF16);

        let attached = build_tray_view_model(&TrayStatusInputs {
            managed: false,
            dashboard_ready: true,
            supervisor_paused: false,
            gateway_running: false,
            gateway_restarting: false,
            watchdog_phase: Phase::Off,
            connected_platforms: vec![],
            active_tasks: 0,
            update_available_version: None,
        });
        assert_eq!(attached.status_line, "● 已连接外部后端");
        assert!(!attached.gateway_action_enabled);
        assert_eq!(attached.updates_label, "检查更新");

        let restarting = build_tray_view_model(&TrayStatusInputs {
            managed: true,
            dashboard_ready: true,
            supervisor_paused: false,
            gateway_running: false,
            gateway_restarting: true,
            watchdog_phase: Phase::Starting,
            connected_platforms: vec![],
            active_tasks: 0,
            update_available_version: None,
        });
        assert_eq!(restarting.gateway_action_label, "网关重启中…");
        assert!(!restarting.gateway_action_enabled);
    }

    #[test]
    fn tooltip_truncation_respects_windows_utf16_limit() {
        let short = "Hermes · ● 网关运行中";
        assert_eq!(truncate_tooltip(short, WINDOWS_TOOLTIP_MAX_UTF16), short);

        let long_cjk = "测试状态".repeat(60);
        let truncated = truncate_tooltip(&long_cjk, WINDOWS_TOOLTIP_MAX_UTF16);
        assert!(truncated.ends_with('…'));
        assert!(truncated.encode_utf16().count() <= WINDOWS_TOOLTIP_MAX_UTF16);

        // Surrogate-pair emoji (2 UTF-16 code units each) never splits mid-character.
        let emojis = "🚀".repeat(80);
        let truncated_emoji = truncate_tooltip(&emojis, WINDOWS_TOOLTIP_MAX_UTF16);
        assert!(truncated_emoji.ends_with('…'));
        assert!(truncated_emoji.encode_utf16().count() <= WINDOWS_TOOLTIP_MAX_UTF16);
    }

    #[test]
    fn only_left_button_release_opens_main_window() {
        assert!(click_should_open_main(
            MouseButton::Left,
            Some(MouseButtonState::Up)
        ));
        assert!(click_should_open_main(MouseButton::Left, None));
        assert!(!click_should_open_main(
            MouseButton::Left,
            Some(MouseButtonState::Down)
        ));
        assert!(!click_should_open_main(
            MouseButton::Right,
            Some(MouseButtonState::Up)
        ));
        assert!(!click_should_open_main(MouseButton::Middle, None));
    }

    #[test]
    fn hidden_to_tray_reports_duration_once() {
        let mut state = HiddenToTray::default();
        let t0 = Instant::now();
        assert_eq!(state.show(t0), None);
        state.hide(t0);
        // 重复收起不重置起点。
        state.hide(t0 + Duration::from_secs(5));
        assert_eq!(
            state.show(t0 + Duration::from_secs(700)),
            Some(Duration::from_secs(700))
        );
        // 已经显示过：之后的焦点变化不再算一次“重新显示”。
        assert_eq!(state.show(t0 + Duration::from_secs(800)), None);
    }

    #[test]
    fn web_content_terminated_flag_consumes_once() {
        assert!(!take_web_content_terminated());
        mark_web_content_terminated();
        assert!(take_web_content_terminated());
        assert!(!take_web_content_terminated());
    }

    #[test]
    fn pending_tray_route_consumes_once() {
        record_pending_tray_route("/background");
        assert_eq!(take_pending_tray_route().as_deref(), Some("/background"));
        assert_eq!(take_pending_tray_route(), None);
    }

    #[test]
    fn macos_tray_template_icon_is_44x44_monochrome_with_transparent_margin() {
        let icon = macos_tray_template_icon();
        assert_eq!(icon.width(), 44);
        assert_eq!(icon.height(), 44);
        let rgba = icon.rgba();
        assert_eq!(rgba.len(), 44 * 44 * 4);
        assert_transparent_outer_border(&icon, "tray-macos-template");

        // 模板图标有效像素必须为纯黑单色（仅靠 alpha 表达轮廓，交给 macOS 自动反色）。
        let mut opaque_pixels = 0usize;
        for px in rgba.as_chunks::<4>().0 {
            if px[3] > 0 {
                assert_eq!(px[0], 0, "template red channel must be 0");
                assert_eq!(px[1], 0, "template green channel must be 0");
                assert_eq!(px[2], 0, "template blue channel must be 0");
                if px[3] == 255 {
                    opaque_pixels += 1;
                }
            }
        }
        assert!(
            opaque_pixels > 200,
            "expected visible opaque glyph pixels, got {opaque_pixels}"
        );
        assert!(
            count_center_visible_pixels(&icon) > 100,
            "expected non-empty center silhouette for macOS template icon"
        );
    }

    #[test]
    fn windows_taskbar_icons_decode_with_transparent_margin_and_correct_polarity() {
        let light_taskbar = windows_light_taskbar_tray_icon();
        let dark_taskbar = windows_dark_taskbar_tray_icon();

        for (label, icon) in [
            ("tray-windows-light-taskbar", &light_taskbar),
            ("tray-windows-dark-taskbar", &dark_taskbar),
        ] {
            assert_eq!(icon.width(), 32, "{label} width");
            assert_eq!(icon.height(), 32, "{label} height");
            assert_eq!(icon.rgba().len(), 32 * 32 * 4, "{label} rgba byte length");
            assert_transparent_outer_border(icon, label);
            assert!(
                count_center_visible_pixels(icon) > 50,
                "{label} center region must be non-empty"
            );
        }

        // 浅色任务栏图标必须为深色像素（#111111），深色任务栏图标必须为亮色像素（#FFFFFF）。
        let light_lum = average_visible_luminance(&light_taskbar);
        let dark_lum = average_visible_luminance(&dark_taskbar);
        assert!(
            light_lum < 32.0,
            "light-taskbar tray icon should use dark strokes, got luminance {light_lum:.1}"
        );
        assert!(
            dark_lum > 240.0,
            "dark-taskbar tray icon should use bright white strokes, got luminance {dark_lum:.1}"
        );

        // 两套 Windows 图标必须源自同一份几何轮廓（alpha 通道逐像素一致）。
        let light_alphas: Vec<u8> = light_taskbar
            .rgba()
            .as_chunks::<4>()
            .0
            .iter()
            .map(|p| p[3])
            .collect();
        let dark_alphas: Vec<u8> = dark_taskbar
            .rgba()
            .as_chunks::<4>()
            .0
            .iter()
            .map(|p| p[3])
            .collect();
        assert_eq!(light_alphas, dark_alphas);
    }

    #[test]
    fn maps_windows_system_uses_light_theme_registry_values() {
        assert_eq!(
            windows_taskbar_theme_from_registry_value(Some(1)),
            WindowsTaskbarTheme::Light
        );
        assert_eq!(
            windows_taskbar_theme_from_registry_value(Some(0)),
            WindowsTaskbarTheme::Dark
        );
        assert_eq!(
            windows_taskbar_theme_from_registry_value(None),
            WindowsTaskbarTheme::Dark
        );
        // 非 0/1 异常值安全回退深色任务栏默认项。
        assert_eq!(
            windows_taskbar_theme_from_registry_value(Some(2)),
            WindowsTaskbarTheme::Dark
        );
        assert_eq!(
            windows_taskbar_theme_from_registry_value(Some(u32::MAX)),
            WindowsTaskbarTheme::Dark
        );

        assert!(
            average_visible_luminance(&windows_tray_icon_for_theme(WindowsTaskbarTheme::Light))
                < 32.0
        );
        assert!(
            average_visible_luminance(&windows_tray_icon_for_theme(WindowsTaskbarTheme::Dark))
                > 240.0
        );
    }

    #[test]
    fn linux_tray_icon_decodes_as_transparent_high_contrast_pyramid() {
        let icon = linux_tray_icon();
        assert_eq!(icon.width(), 32);
        assert_eq!(icon.height(), 32);
        assert_transparent_outer_border(&icon, "linux-tray");
        assert!(count_center_visible_pixels(&icon) > 50);
        assert!(average_visible_luminance(&icon) > 240.0);
    }
}
